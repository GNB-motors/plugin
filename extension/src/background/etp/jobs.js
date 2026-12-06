/**
 * eTP jobs — Background Module
 * ─────────────────────────────
 * Claim one job, run it through the portal adapter, post the outcome back.
 *
 *   POST /api/extension/etp/jobs/claim       { installId } → { job }
 *   POST /api/extension/etp/jobs/:id/result  { installId, outcome, ... } → { ok }
 *
 * The server owns the deadline logic (which pass is at risk, when a job may
 * be created). The extension only drives the portal and reports what the
 * portal said — including the page text before and after the action, so the
 * server can parse it and the owner can see what happened.
 */

import { backendFetch } from '../backendApi.js';
import { createLogger } from '../logger.js';
import { getInstallId, unwrapEnvelope } from './session.js';
import * as portalAdapter from './adapters/ekhanij-mp-1.js';
import { guardPageMatchesJob, pageHasNoResult } from './verify.js';

const logger = createLogger('EtpJobs');

export const OUTCOME_OK = 'OK';
export const OUTCOME_FAILED = 'FAILED';
export const OUTCOME_REFUSED = 'REFUSED';

export const JOB_TYPE_EXTEND = 'EXTEND';
export const JOB_TYPE_VERIFY = 'VERIFY';

/** The reason an extend job is refused until the portal flow is mapped. */
const EXTEND_NOT_MAPPED = portalAdapter.EXTEND_NOT_MAPPED;

/**
 * Ask the server for one job. `null` means there is nothing to do.
 *
 * @param {{ installId?: string }} opts
 * @returns {Promise<object|null>}
 */
export async function claimJob({ installId } = {}) {
  const id = installId || (await getInstallId());
  const response = await backendFetch('/etp/jobs/claim', {
    method: 'POST',
    body: JSON.stringify({ installId: id }),
  });
  const body = unwrapEnvelope(await response.json());
  return body?.job || null;
}

/**
 * Report the outcome of a job.
 *
 * @param {string} jobId
 * @param {object} result  { outcome, newValidUpto, fields, pageTextBefore, pageTextAfter, error }
 * @param {{ installId?: string }} opts
 */
export async function postResult(jobId, result, { installId } = {}) {
  const id = installId || (await getInstallId());
  const response = await backendFetch(`/etp/jobs/${jobId}/result`, {
    method: 'POST',
    body: JSON.stringify({
      installId: id,
      outcome: result.outcome,
      newValidUpto: result.newValidUpto ?? null,
      fields: result.fields ?? null,
      pageTextBefore: result.pageTextBefore ?? null,
      pageTextAfter: result.pageTextAfter ?? null,
      error: result.error ?? null,
    }),
  });
  return unwrapEnvelope(await response.json());
}

/**
 * Run one job against the portal.
 *
 * - EXTEND  → not mapped until the owner's HAR arrives: REFUSED with
 *             EXTEND_NOT_MAPPED_UNTIL_HAR (never a guess at the portal).
 * - VERIFY  → the public page is read; the raw result text goes to the
 *             server, which parses it.
 *
 * The guard runs before anything is reported as done: if the page shows a
 * different pass number or vehicle than the job, the job is REFUSED.
 *
 * @param {object} job
 * @param {{ adapter?: object, driver?: object }} opts
 */
export async function runJob(job, { adapter = portalAdapter, driver } = {}) {
  if (!job || !job.type) {
    return { outcome: OUTCOME_FAILED, error: 'JOB_TYPE_MISSING' };
  }

  if (job.type === JOB_TYPE_EXTEND) {
    try {
      const res = await adapter.extend(job, { driver });
      return {
        outcome: OUTCOME_OK,
        newValidUpto: res?.newValidUpto ?? null,
        fields: res?.fields ?? null,
        pageTextBefore: res?.pageTextBefore ?? null,
        pageTextAfter: res?.pageTextAfter ?? null,
        error: null,
      };
    } catch (err) {
      const reason = err?.message || 'EXTEND_FAILED';
      const outcome = reason === EXTEND_NOT_MAPPED ? OUTCOME_REFUSED : OUTCOME_FAILED;
      logger.warn(`Extend job ${job.id ?? '?'} → ${outcome}: ${reason}`);
      return { outcome, error: reason };
    }
  }

  if (job.type === JOB_TYPE_VERIFY) {
    try {
      const res = await adapter.verify(job.passNumber, { driver, tabId: job.tabId });
      const guard = guardPageMatchesJob(job, res.pageTextAfter);

      if (!guard.ok) {
        logger.warn(`Verify job ${job.id ?? '?'} refused: ${guard.reason}`);
        return {
          outcome: OUTCOME_REFUSED,
          error: guard.reason,
          fields: {
            reason: guard.reason,
            detail: guard.detail,
            passNumber: job.passNumber ?? null,
            vehicleReg: job.vehicleReg ?? null,
          },
          pageTextBefore: res.pageTextBefore ?? null,
          pageTextAfter: res.pageTextAfter ?? null,
        };
      }

      if (pageHasNoResult(res.pageTextAfter)) {
        return {
          outcome: OUTCOME_FAILED,
          error: 'PAGE_NO_RESULT',
          fields: { passNumber: job.passNumber ?? null, vehicleReg: job.vehicleReg ?? null },
          pageTextBefore: res.pageTextBefore ?? null,
          pageTextAfter: res.pageTextAfter ?? null,
        };
      }

      return {
        outcome: OUTCOME_OK,
        newValidUpto: null,
        fields: {
          passNumber: job.passNumber ?? null,
          vehicleReg: job.vehicleReg ?? null,
          pageText: res.pageTextAfter,
        },
        pageTextBefore: res.pageTextBefore ?? null,
        pageTextAfter: res.pageTextAfter ?? null,
        error: null,
      };
    } catch (err) {
      const reason = err?.message || 'VERIFY_FAILED';
      logger.warn(`Verify job ${job.id ?? '?'} failed: ${reason}`);
      return {
        outcome: OUTCOME_FAILED,
        error: reason,
        fields: { passNumber: job.passNumber ?? null, vehicleReg: job.vehicleReg ?? null },
      };
    }
  }

  return { outcome: OUTCOME_FAILED, error: `UNKNOWN_JOB_TYPE:${job.type}` };
}

/**
 * One round: claim a job (if any), run it, report it.
 *
 * @param {{ adapter?: object, driver?: object, installId?: string }} opts
 */
export async function processNextJob({ adapter = portalAdapter, driver, installId } = {}) {
  const job = await claimJob({ installId });
  if (!job) return { ran: false };

  const result = await runJob(job, { adapter, driver });
  await postResult(job.id, result, { installId });
  return { ran: true, jobId: job.id, ...result };
}
