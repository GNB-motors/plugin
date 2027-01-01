/**
 * One drop detector for FleetEdge, iALERT and WheelsEye.
 * ────────────────────────────────────────────────────
 * A "drop" is an account that was sending data and now needs the user to sign
 * in again. We tell the user once per drop, and again only after the account
 * has recovered in between.
 *
 * The first successful status after install or login is a baseline: accounts
 * that are already broken then are remembered silently, so a new install never
 * fires a burst of notifications. State lives in chrome.storage.local so a
 * service worker restart does not re-notify.
 */

const KEY = 'accountDrops';
const NOTIFICATION_PREFIX = 'gnb-drop-';

import { deriveAccountStatus } from './utils.js';

const PORTALS = {
  fleetedge: 'FleetEdge',
  ialert: 'iALERT',
  wheelseye: 'WheelsEye',
};

async function readState() {
  try {
    const store = await chrome.storage.local.get(KEY);
    const state = store?.[KEY];
    return {
      baselined: { ...(state?.baselined || {}) },
      notified: { ...(state?.notified || {}) },
    };
  } catch {
    return { baselined: {}, notified: {} };
  }
}

async function writeState(state) {
  try {
    await chrome.storage.local.set({ [KEY]: state });
  } catch {
    // Losing the state only costs us a possible repeat notification.
  }
}

/** Does this account need the user to sign in again? */
export function isDropped(provider, account, nowMs = Date.now()) {
  if (!account || typeof account !== 'object') return false;
  const status = String(account.status || '').toUpperCase();
  const accountStatus = String(account.accountStatus || '').toUpperCase();
  // DISABLED means an admin switched the account off: not a drop, no alert.
  if (status === 'NEEDS_REAUTH' || accountStatus === 'AUTH_FAILED') return true;
  if (provider === 'fleetedge') return deriveAccountStatus(account, nowMs) === 'expired';
  return false;
}

function accountName(account) {
  return account?.friendlyName || account?.name || account?.fleetId || 'An account';
}

function dropMessage(provider, account) {
  const reason = String(account?.lastErrorMessage || '').trim();
  const why = reason || `Signed out of ${PORTALS[provider] || 'the portal'}`;
  const n = Number(account?.vehicleCount) || 0;
  const trucks = n === 1 ? '1 truck is affected.' : n > 1 ? `${n} trucks are affected.` : '';
  return [`${why.replace(/\.+$/, '')}.`, trucks].filter(Boolean).join(' ');
}

function notifyDrop(provider, account) {
  const id = `${NOTIFICATION_PREFIX}${provider}-${account.accountId}`;
  try {
    chrome.notifications?.create?.(id, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: `${accountName(account)} stopped sending data`,
      message: dropMessage(provider, account),
      buttons: [{ title: 'Reconnect' }, { title: 'Later' }],
    });
  } catch {
    // notifications are a convenience only
  }
  return id;
}

/**
 * Feed one status reply into the detector.
 * Only a reply that says success: true counts; anything else (failed call,
 * logged out, cached rows) changes nothing.
 * Calls are serialised so the popup and the alarm cannot both notify.
 * @param {'fleetedge'|'ialert'|'wheelseye'} provider
 * @param {{ success?: boolean, accounts?: Array }} result
 * @returns {Promise<{ notified: string[] }>} ids of the notifications fired
 */
export function processStatus(provider, result) {
  const run = chain.then(() => processStatusNow(provider, result));
  chain = run.then(
    () => {},
    () => {}
  );
  return run;
}

let chain = Promise.resolve();

async function processStatusNow(provider, result) {
  // A failed status call tells us nothing: change nothing.
  if (!result || result.success !== true) return { notified: [] };
  const accounts = Array.isArray(result.accounts) ? result.accounts : [];
  const state = await readState();
  const prefix = `${provider}:`;
  const now = Date.now();
  const seen = new Set();

  if (!state.baselined[provider]) {
    state.baselined[provider] = true;
    for (const account of accounts) {
      if (isDropped(provider, account, now)) state.notified[`${prefix}${account.accountId}`] = true;
    }
    await writeState(state);
    return { notified: [] };
  }

  const notified = [];
  for (const account of accounts) {
    const key = `${prefix}${account.accountId}`;
    seen.add(key);
    const dropped = isDropped(provider, account, now);
    if (dropped && !state.notified[key]) {
      state.notified[key] = true;
      notified.push(notifyDrop(provider, account));
    } else if (!dropped && state.notified[key]) {
      delete state.notified[key]; // recovered: re-arm for the next drop
    }
  }

  // An account that is simply gone was removed by the user, not dropped.
  for (const key of Object.keys(state.notified)) {
    if (key.startsWith(prefix) && !seen.has(key)) delete state.notified[key];
  }

  await writeState(state);
  return { notified };
}

/** Forget everything (logout, reset, or a different user on this browser). */
export async function resetDrops() {
  try {
    await chrome.storage.local.remove(KEY);
  } catch {
    // best effort
  }
}

/** @returns {{ provider: string, accountId: string }|null} */
export function parseDropNotification(id) {
  const raw = String(id || '');
  if (!raw.startsWith(NOTIFICATION_PREFIX)) return null;
  const rest = raw.slice(NOTIFICATION_PREFIX.length);
  const cut = rest.indexOf('-');
  if (cut <= 0) return null;
  const provider = rest.slice(0, cut);
  const accountId = rest.slice(cut + 1);
  if (!PORTALS[provider] || !accountId) return null;
  return { provider, accountId };
}

/**
 * A notification button was pressed.
 * @param {string} id
 * @param {number} buttonIndex 0 = Reconnect, 1 = Later
 * @param {(provider: string, accountId: string) => Promise<unknown>} connect
 */
export async function handleDropButton(id, buttonIndex, connect) {
  const parsed = parseDropNotification(id);
  if (!parsed) return { handled: false };
  try {
    chrome.notifications?.clear?.(id);
  } catch {
    // best effort
  }
  if (buttonIndex !== 0) return { handled: true, action: 'later' };
  if (typeof connect === 'function') {
    await connect(parsed.provider, parsed.accountId);
  }
  return { handled: true, action: 'reconnect', ...parsed };
}

/** The notification body was clicked: dismiss it, never wipe portal data. */
export async function handleDropClick(id) {
  if (!parseDropNotification(id)) return { handled: false };
  try {
    chrome.notifications?.clear?.(id);
  } catch {
    // best effort
  }
  return { handled: true, action: 'later' };
}
