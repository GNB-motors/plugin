/**
 * WheelsEye Link — Background Module
 * ───────────────────────────────────
 * Coordinates:
 *   1. Opens WheelsEye for sign-in (capture scripts are manifest-declared)
 *   2. Links a captured session to the backend (POST /api/extension/wheelseye/link-token)
 *   3. Manages WheelsEye account status
 *
 * Unlike iALERT there is NO token rotation / refresh path: WheelsEye's token is
 * opaque with no refresh endpoint. When the backend rejects it the link goes
 * NEEDS_REAUTH and the user reconnects by re-opening WheelsEye.
 */

import { createLogger } from './logger.js';
import { getStorage, setStorage } from './utils.js';
import { backendFetch } from './backendApi.js';
import { createLayerLogger, LAYERS } from './telemetry.js';
import {
  wheelseyeWaitingBanner,
  wheelseyeLinkedBanner,
  wheelseyeFailureBanner,
} from '../shared/linkBanners.js';

const logger = createLogger('WheelseyeLink');
const wheelseyeTel = createLayerLogger(LAYERS.WHEELSEYE);

const WHEELSEYE_ORIGIN = 'https://wheelseye.com';

// Storage key for WheelsEye metadata (NEVER store tokens).
const WHEELSEYE_META_KEY = 'wheelseyeMeta';

async function setWheelseyeMeta(meta) {
  return setStorage({ [WHEELSEYE_META_KEY]: meta });
}

// Serialize all read-modify-write flows touching WheelsEye storage.
let _linkChain = Promise.resolve();
export function withLinkLock(fn) {
  const next = _linkChain.then(fn, fn);
  _linkChain = next.catch(() => {});
  return next;
}

/**
 * "Connect WheelsEye": the capture scripts are manifest-declared for
 * wheelseye.com, so connecting is just opening WheelsEye for the user to sign
 * in — the sign-in is what gets linked. chrome.tabs.create needs no "tabs"
 * permission.
 */
export async function openWheelseyeForSignIn() {
  try {
    await chrome.tabs.create({ url: `${WHEELSEYE_ORIGIN}/` });
    wheelseyeTel.info('Opened WheelsEye for sign-in');
    return { success: true };
  } catch (err) {
    wheelseyeTel.error('Failed to open WheelsEye', { error: err.message });
    return { success: false, error: err.message };
  }
}

/**
 * Link a WheelsEye session to the backend.
 * @param {Object} session - { token, oId }
 */
export async function linkWheelseyeSession(session) {
  const { token, oId } = session || {};

  return withLinkLock(async () => {
    try {
      if (!token || !oId) {
        return { success: false, error: 'WheelsEye session is incomplete (sign in again)' };
      }
      wheelseyeTel.info('Linking WheelsEye session to backend');
      const response = await backendFetch('/wheelseye/link-token', {
        method: 'POST',
        body: JSON.stringify({ token, oId }),
      });

      const data = await response.json();
      const result = data.data;

      // Store metadata (no tokens!) — oId only.
      await setWheelseyeMeta({ oId });

      logger.info(`WheelsEye linked: ${result?.accountId || 'unknown'}`);
      wheelseyeTel.info('WheelsEye linked', { accountId: result?.accountId });

      return { success: true, accountId: result?.accountId };
    } catch (err) {
      logger.error('Failed to link WheelsEye session:', err.message);
      wheelseyeTel.error('WheelsEye link failed', { error: err.message });
      return { success: false, error: err.message, code: err.code || null };
    }
  });
}

/**
 * Refresh WheelsEye status from the backend.
 */
export async function refreshWheelseyeStatus() {
  return withLinkLock(async () => {
    try {
      const response = await backendFetch('/wheelseye/status');
      const data = await response.json();
      // GET /api/extension/wheelseye/status → { status, data: [row, …] }; rows
      // carry no tokens.
      const accounts = Array.isArray(data?.data) ? data.data : [];

      await setStorage({ wheelseyeAccounts: accounts });

      wheelseyeTel.debug('WheelsEye status refreshed', { accountCount: accounts.length });
      return { success: true, accounts };
    } catch (err) {
      const store = await getStorage(['wheelseyeAccounts']);
      wheelseyeTel.warn('WheelsEye status fetch failed, using cache', { error: err.message });
      return {
        success: false,
        error: err.message,
        errorStatus: err.status ?? null,
        accounts: store.wheelseyeAccounts || [],
      };
    }
  });
}

/**
 * Unlink a WheelsEye account.
 * @param {string} accountId - Account ID to unlink, or null for all.
 */
export async function unlinkWheelseye(accountId) {
  return withLinkLock(async () => {
    try {
      const path = accountId
        ? `/wheelseye/unlink/${encodeURIComponent(accountId)}`
        : '/wheelseye/unlink';

      await backendFetch(path, {
        method: 'POST',
        body: accountId ? undefined : JSON.stringify({ all: true }),
      });

      if (!accountId) {
        await setWheelseyeMeta(null);
        await setStorage({ wheelseyeAccounts: [] });
      }

      logger.info(`WheelsEye unlinked: ${accountId || 'all'}`);
      wheelseyeTel.info('WheelsEye unlinked', { accountId });
      return { success: true };
    } catch (err) {
      logger.error('Failed to unlink WheelsEye:', err.message);
      wheelseyeTel.error('WheelsEye unlink failed', { error: err.message });
      return { success: false, error: err.message };
    }
  });
}

// ─── Connect button: use a WheelsEye tab the user already has ────────────────
// The extension may not list WheelsEye tabs by URL (no host permission), so each
// WheelsEye page's reader reports its tab id (WHEELSEYE_TAB_READY) and we keep
// the ids in session storage. Tab ids only — never a session or token.
const WHEELSEYE_TABS_KEY = 'wheelseyeTabIds';

async function getTrackedWheelseyeTabs() {
  try {
    const store = await chrome.storage.session.get([WHEELSEYE_TABS_KEY]);
    return Array.isArray(store[WHEELSEYE_TABS_KEY]) ? store[WHEELSEYE_TABS_KEY] : [];
  } catch {
    return [];
  }
}

async function setTrackedWheelseyeTabs(ids) {
  try {
    await chrome.storage.session.set({ [WHEELSEYE_TABS_KEY]: ids });
  } catch {
    // session storage unavailable: Connect falls back to opening WheelsEye
  }
}

/** A WheelsEye page loaded in this tab (newest last). */
export async function trackWheelseyeTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  const ids = (await getTrackedWheelseyeTabs()).filter((id) => id !== tabId);
  ids.push(tabId);
  await setTrackedWheelseyeTabs(ids.slice(-10));
}

export async function untrackWheelseyeTab(tabId) {
  const ids = await getTrackedWheelseyeTabs();
  if (ids.includes(tabId)) await setTrackedWheelseyeTabs(ids.filter((id) => id !== tabId));
}

// ── Consent gate ──────────────────────────────────────────────────────────
// A WheelsEye sign-in forwards its own session (wheelseyeSessionReader →
// WHEELSEYE_SESSION_CAPTURED). That auto-link must fire ONLY when the user asked
// for it — i.e. pressed "Connect" within the last few minutes. connectWheelseye()
// arms this short-lived flag; the background's SESSION_CAPTURED handler checks it
// and ignores any sign-in not preceded by a Connect, so a staff member signing
// into their own WheelsEye account never silently ships that token to GNB.
// Stored in chrome.storage.session (ephemeral, cleared on browser restart); the
// value is a timestamp, never a token.
const WHEELSEYE_CONNECT_PENDING_KEY = 'wheelseyeConnectPending';
const WHEELSEYE_CONNECT_PENDING_TTL_MS = 10 * 60 * 1000; // 10 minutes

async function setConnectPending() {
  try {
    await chrome.storage.session.set({ [WHEELSEYE_CONNECT_PENDING_KEY]: Date.now() });
  } catch {
    // session storage unavailable: auto-link simply won't fire (safe default)
  }
}

/** True iff Connect was pressed within the TTL — the only window auto-link may use. */
export async function connectPendingFresh() {
  try {
    const store = await chrome.storage.session.get([WHEELSEYE_CONNECT_PENDING_KEY]);
    const at = store[WHEELSEYE_CONNECT_PENDING_KEY];
    return typeof at === 'number' && Date.now() - at < WHEELSEYE_CONNECT_PENDING_TTL_MS;
  } catch {
    return false;
  }
}

export async function clearConnectPending() {
  try {
    await chrome.storage.session.remove(WHEELSEYE_CONNECT_PENDING_KEY);
  } catch {
    // best effort: the flag self-expires after the TTL regardless
  }
}

async function sendBanner(tabId, banner) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'GNB_BANNER', banner });
  } catch {
    // best effort: the popup still reports the outcome
  }
}

async function focusTab(tabId) {
  try {
    await chrome.tabs.update(tabId, { active: true });
    const tab = await chrome.tabs.get(tabId);
    if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    // focusing is a convenience only
  }
}

/**
 * The popup's "Connect WheelsEye".
 *   1. A WheelsEye tab already holds a fresh sign-in → link it now.
 *   2. A WheelsEye tab is open but not signed in → bring it forward and say what to do.
 *   3. Otherwise → open WheelsEye for the user to sign in (the sign-in links itself).
 * @returns {Promise<{ success: boolean, state: 'LINKED'|'FAILED'|'WAITING',
 *                     tab?: 'focused'|'opened', accountId?: string, error?: string }>}
 */
export async function connectWheelseye() {
  // Arm the consent window: from here, a WheelsEye sign-in may auto-link for a
  // few minutes. Pressing Connect is the user's explicit "yes".
  await setConnectPending();
  const ids = (await getTrackedWheelseyeTabs()).slice().reverse(); // newest first
  let waitingTab = null;
  for (const tabId of ids) {
    let reply;
    try {
      reply = await chrome.tabs.sendMessage(tabId, { type: 'READ_WHEELSEYE_SESSION' });
    } catch {
      await untrackWheelseyeTab(tabId); // closed, navigated away or reloaded extension
      continue;
    }
    // A usable session needs BOTH the token and the oId.
    if (reply?.session?.token && reply.session.oId) {
      const result = await linkWheelseyeSession(reply.session);
      if (result.success) {
        await sendBanner(tabId, wheelseyeLinkedBanner());
        return { success: true, state: 'LINKED', accountId: result.accountId };
      }
      await sendBanner(tabId, wheelseyeFailureBanner(result));
      return { success: false, state: 'FAILED', error: result.error };
    }
    if (waitingTab == null) waitingTab = tabId;
  }

  if (waitingTab != null) {
    await focusTab(waitingTab);
    await sendBanner(waitingTab, wheelseyeWaitingBanner());
    wheelseyeTel.info('WheelsEye connect: waiting for sign-in on an open tab');
    return { success: true, state: 'WAITING', tab: 'focused' };
  }

  const opened = await openWheelseyeForSignIn();
  if (!opened.success) return { success: false, state: 'FAILED', error: opened.error };
  return { success: true, state: 'WAITING', tab: 'opened' };
}
