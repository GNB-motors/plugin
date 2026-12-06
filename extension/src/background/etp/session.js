/**
 * eTP session — Background Module
 * ────────────────────────────────
 * Tells the server what this PC can do: is the user signed in to eKhanij,
 * and which adapter version answered. Without that the server cannot tell
 * "the autopilot is not set up" from "the autopilot failed", and the ladder
 * cannot say which one it is.
 *
 * Heartbeat: POST /api/extension/etp/session
 *   body { installId, state: 'LOGGED_IN'|'LOGGED_OUT', portal, adapterVersion }
 *   →    { ok, pollSeconds }
 *
 * `pollSeconds` is the cadence the server wants back; the alarm in
 * `index.js` uses it, so the extension polls faster while work is waiting.
 */

import { backendFetch } from '../backendApi.js';
import { getStorage, setStorage } from '../utils.js';
import { createLogger } from '../logger.js';
import * as portalAdapter from './adapters/ekhanij-mp-1.js';

const logger = createLogger('EtpSession');

export const INSTALL_ID_KEY = 'etpInstallId';
export const SESSION_KEY = 'etpSession';
export const DEFAULT_POLL_SECONDS = 120;

/**
 * Ops responses use the envelope `{ status, data }`; the extension routes
 * may also answer flat. Accept both.
 */
export function unwrapEnvelope(body) {
  if (body && typeof body === 'object' && body.data && typeof body.data === 'object') {
    return body.data;
  }
  return body && typeof body === 'object' ? body : {};
}

/**
 * A stable id for this browser profile. The server uses it to tell one
 * installed PC from another.
 */
export async function getInstallId() {
  const store = await getStorage([INSTALL_ID_KEY]);
  if (store[INSTALL_ID_KEY]) return store[INSTALL_ID_KEY];

  const installId =
    globalThis.crypto?.randomUUID?.() ??
    `etp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await setStorage({ [INSTALL_ID_KEY]: installId });
  return installId;
}

/**
 * Report the sign-in state to the server.
 *
 * @param {'LOGGED_IN'|'LOGGED_OUT'} state
 * @param {{ installId?: string }} opts
 */
export async function reportSession(state, { installId } = {}) {
  const id = installId || (await getInstallId());
  const response = await backendFetch('/etp/session', {
    method: 'POST',
    body: JSON.stringify({
      installId: id,
      state,
      portal: portalAdapter.PORTAL,
      adapterVersion: portalAdapter.ADAPTER_VERSION,
    }),
  });

  const body = unwrapEnvelope(await response.json());
  const pollSeconds =
    Number(body.pollSeconds) > 0 ? Number(body.pollSeconds) : DEFAULT_POLL_SECONDS;

  await setStorage({
    [SESSION_KEY]: {
      installId: id,
      state,
      portal: portalAdapter.PORTAL,
      adapterVersion: portalAdapter.ADAPTER_VERSION,
      lastSeenAt: Date.now(),
      pollSeconds,
    },
  });

  logger.info(`eTP session reported: ${state}`);
  return { ok: body.ok !== false, state, pollSeconds, installId: id };
}

/** An open eKhanij tab, if the user has one. */
export async function findEkhanijTab() {
  try {
    const tabs = await chrome.tabs.query({ url: `${portalAdapter.PORTAL_ORIGIN}/*` });
    return tabs?.[0] || null;
  } catch (err) {
    // No host permission yet, or no such tab — both mean "not signed in".
    logger.debug(`No eKhanij tab found: ${err.message}`);
    return null;
  }
}

/**
 * LOGGED_IN / LOGGED_OUT, read from the portal page.
 * Never throws — a portal we cannot read is treated as logged out.
 */
export async function detectLoginState({
  adapter = portalAdapter,
  driver,
  tabProvider = findEkhanijTab,
} = {}) {
  const tab = await tabProvider();
  if (!tab) return 'LOGGED_OUT';

  try {
    const loggedIn = await adapter.isLoggedIn(tab, { driver });
    return loggedIn ? 'LOGGED_IN' : 'LOGGED_OUT';
  } catch (err) {
    logger.warn(`Could not read the eKhanij sign-in state: ${err.message}`);
    return 'LOGGED_OUT';
  }
}

/**
 * One heartbeat: read the sign-in state, then report it.
 *
 * @param {{ adapter?: object, driver?: object, tabProvider?: Function }} opts
 */
export async function heartbeat({ adapter = portalAdapter, driver, tabProvider } = {}) {
  const state = await detectLoginState({ adapter, driver, tabProvider });
  return reportSession(state);
}
