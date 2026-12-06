/**
 * eTP autopilot — Background Module (entry point)
 * ───────────────────────────────────────────────
 * The eKhanij side of the papers layer: this PC can read a pass from the
 * Madhya Pradesh eKhanij portal so the server can check it against what it
 * believes, and (once the owner's HAR lands on 6 Dec) extend it.
 *
 * What the extension does, once a minute or two:
 *
 *   1. heartbeat  — is the user signed in to eKhanij?  → POST /etp/session
 *   2. claim      — is there one job waiting?          → POST /etp/jobs/claim
 *   3. run        — drive the portal                   (adapters/ekhanij-mp-1.js)
 *   4. report     — what the portal said              → POST /etp/jobs/:id/result
 *
 * The whole flow is off until the owner turns it on from the popup, which
 * is also where the optional host permission is asked for — the install
 * screen stays clean, exactly like the FleetEdge permission.
 */

import { getStorage, setStorage } from '../utils.js';
import { createLogger } from '../logger.js';
import * as adapter from './adapters/ekhanij-mp-1.js';
import { heartbeat } from './session.js';
import { processNextJob } from './jobs.js';

const logger = createLogger('EtpAutopilot');

export const ADAPTER_VERSION = adapter.ADAPTER_VERSION;
export const PORTAL = adapter.PORTAL;
export const PORTAL_ORIGIN = adapter.PORTAL_ORIGIN;
export const VERIFY_URL = adapter.VERIFY_URL;
export const LOGIN_URL = adapter.LOGIN_URL;

/** The optional host permission the popup asks for. */
export const ETP_HOST_PERMISSION = `${PORTAL_ORIGIN}/*`;

export const AUTOPILOT_KEY = 'etpAutopilot';

/** Has the owner turned the autopilot on? */
export async function isAutopilotEnabled() {
  const store = await getStorage([AUTOPILOT_KEY]);
  return store[AUTOPILOT_KEY]?.enabled === true;
}

/** Turn the autopilot on or off (the permission is asked for in the popup). */
export async function setAutopilotEnabled(enabled) {
  await setStorage({
    [AUTOPILOT_KEY]: { enabled: Boolean(enabled), updatedAt: Date.now() },
  });
  return getAutopilotStatus();
}

/** Has Chrome granted the optional eKhanij host permission? */
export async function hasHostPermission() {
  try {
    return await chrome.permissions.contains({ origins: [ETP_HOST_PERMISSION] });
  } catch {
    return false;
  }
}

/**
 * What the popup shows: is it on, do we have the permission, and is the user
 * signed in to the portal on this PC.
 */
export async function getAutopilotStatus() {
  const store = await getStorage([AUTOPILOT_KEY, 'etpSession']);
  const session = store.etpSession || null;

  return {
    enabled: store[AUTOPILOT_KEY]?.enabled === true,
    permissionGranted: await hasHostPermission(),
    state: session?.state || 'LOGGED_OUT',
    lastSeenAt: session?.lastSeenAt || null,
    portal: PORTAL,
    adapterVersion: ADAPTER_VERSION,
  };
}

/**
 * One alarm tick: report the sign-in state, then run at most one job.
 *
 * @param {{ adapter?: object, driver?: object }} opts
 */
export async function etpTick({ adapter: portalAdapter = adapter, driver } = {}) {
  if (!(await isAutopilotEnabled())) {
    return { skipped: true, reason: 'the eKhanij autopilot is off' };
  }
  if (!(await hasHostPermission())) {
    return { skipped: true, reason: 'eKhanij access was not granted' };
  }

  let session = null;
  try {
    session = await heartbeat({ adapter: portalAdapter, driver });
  } catch (err) {
    logger.warn(`eTP heartbeat failed: ${err.message}`);
  }

  let job = null;
  try {
    job = await processNextJob({ adapter: portalAdapter, driver });
  } catch (err) {
    logger.warn(`eTP job run failed: ${err.message}`);
  }

  return {
    skipped: false,
    session,
    job,
    pollSeconds: session?.pollSeconds ?? null,
  };
}
