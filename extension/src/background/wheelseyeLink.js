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
import { openConnectTab } from '../shared/connectTabs.js';
import {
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
  // The tab id is saved so only this tab can be closed or given a countdown.
  const opened = await openConnectTab('wheelseye', `${WHEELSEYE_ORIGIN}/`);
  if (!opened.success) {
    wheelseyeTel.error('Failed to open WheelsEye', { error: opened.error });
    return { success: false, error: opened.error };
  }
  wheelseyeTel.info('Opened WheelsEye for sign-in');
  return { success: true };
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
  // The page loaded AFTER the data wipe → this tab may use the armed consent.
  await unblockTabFromConsent(tabId);
}

export async function untrackWheelseyeTab(tabId) {
  const ids = await getTrackedWheelseyeTabs();
  if (ids.includes(tabId)) await setTrackedWheelseyeTabs(ids.filter((id) => id !== tabId));
}

// ── Consent gate ──────────────────────────────────────────────────────────
// A WheelsEye sign-in forwards its own session (wheelseyeSessionReader →
// WHEELSEYE_SESSION_CAPTURED). That auto-link must fire ONLY when the user asked
// for it — i.e. pressed "Connect" within the last few minutes. The background's
// SESSION_CAPTURED handler checks this flag and ignores any sign-in not
// preceded by a Connect, so a staff member signing into their own WheelsEye
// account never silently ships that token to GNB.
//
// The consent is armed LATE — only after the browser data was cleared and just
// before the new tab opens — so a failed wipe leaves nothing armed. Tabs that
// were ALREADY open are blocked: their session predates the wipe, so their
// sign-in is not the one the user asked for.
//
// Stored in chrome.storage.session (ephemeral, cleared on browser restart) as
// { at, blockedTabIds } — a timestamp and tab ids, never a token.
const WHEELSEYE_CONNECT_PENDING_KEY = 'wheelseyeConnectPending';
const WHEELSEYE_CONNECT_PENDING_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Consent writes run one at a time: unblocking a tab is a read then a write, and
// must not write back a consent that a finished link cleared in between.
let _consentChain = Promise.resolve();
function withConsentLock(fn) {
  const next = _consentChain.then(fn, fn);
  _consentChain = next.catch(() => {});
  return next;
}

/** Arm the consent window; the tabs open right now may not use it. */
async function setConnectPending() {
  return withConsentLock(async () => {
    try {
      const blockedTabIds = await getTrackedWheelseyeTabs();
      await chrome.storage.session.set({
        [WHEELSEYE_CONNECT_PENDING_KEY]: { at: Date.now(), blockedTabIds },
      });
    } catch {
      // session storage unavailable: auto-link simply won't fire (safe default)
    }
  });
}

/** A blocked tab loaded a page again → it may use the armed consent. */
async function unblockTabFromConsent(tabId) {
  return withConsentLock(async () => {
    try {
      const store = await chrome.storage.session.get([WHEELSEYE_CONNECT_PENDING_KEY]);
      const value = store[WHEELSEYE_CONNECT_PENDING_KEY];
      if (!value || typeof value !== 'object' || !Array.isArray(value.blockedTabIds)) return;
      if (!value.blockedTabIds.includes(tabId)) return;
      await chrome.storage.session.set({
        [WHEELSEYE_CONNECT_PENDING_KEY]: {
          ...value,
          blockedTabIds: value.blockedTabIds.filter((id) => id !== tabId),
        },
      });
    } catch {
      // best effort: a blocked tab stays blocked
    }
  });
}

/**
 * True iff Connect was pressed within the TTL and this tab may use it.
 * Without a tabId only the TTL is checked. A plain number (old format) is
 * not a valid consent.
 */
export async function connectPendingFresh(tabId) {
  try {
    const store = await chrome.storage.session.get([WHEELSEYE_CONNECT_PENDING_KEY]);
    const value = store[WHEELSEYE_CONNECT_PENDING_KEY];
    if (!value || typeof value !== 'object' || typeof value.at !== 'number') return false;
    if (Date.now() - value.at >= WHEELSEYE_CONNECT_PENDING_TTL_MS) return false;
    if (tabId !== undefined && tabId !== null) {
      const blocked = Array.isArray(value.blockedTabIds) ? value.blockedTabIds : [];
      if (blocked.includes(tabId)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function clearConnectPending() {
  return withConsentLock(async () => {
    try {
      await chrome.storage.session.remove(WHEELSEYE_CONNECT_PENDING_KEY);
    } catch {
      // best effort: the flag self-expires after the TTL regardless
    }
  });
}

/**
 * A WheelsEye sign-in forwarded its session. Link it ONLY if the user's
 * Connect is still armed and this tab is allowed to use it — a tab that was
 * already open is skipped (without clearing the consent) so the sign-in the
 * user is doing in the new tab still links.
 * @param {number|undefined} tabId - id of the tab that sent the capture
 * @param {{ token: string, oId: string }} session
 */
export async function handleWheelseyeSessionCaptured(tabId, session) {
  if (!(await connectPendingFresh(tabId))) {
    wheelseyeTel.info('WHEELSEYE_SESSION_CAPTURED ignored: no recent Connect');
    return { success: false, skipped: true, reason: 'no_connect_pending' };
  }
  wheelseyeTel.info('WheelsEye session captured');
  const linked = await linkWheelseyeSession(session);
  if (linked.success) await clearConnectPending();
  return linked;
}

async function sendBanner(tabId, banner) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'GNB_BANNER', banner });
  } catch {
    // best effort: the popup still reports the outcome
  }
}

/**
 * The popup's "Connect WheelsEye" / "Add".
 *
 *   1. An open WheelsEye tab holds a COMPLETE session (token AND oId) → link
 *      it right away.
 *   2. Everything else → a clean sign-in: clear WheelsEye's data in this
 *      browser and open a new tab (see connectWheelseyeFresh()).
 *
 * Why not "wait on the open tab": a tab signed in to ANOTHER account carries a
 * token but no oId (oId only ever appears in a login answer), so the user would
 * be told to sign in — and the only way to sign in is WheelsEye's Sign out,
 * which kills that other account (401 from that minute, its trucks go dark).
 *
 * With `fresh: true` ("Add" / "Use a different account") step 1 is skipped
 * entirely: the open tab is the old account and must not be linked.
 * @param {{ fresh?: boolean }} [opts]
 * @returns {Promise<{ success: boolean, state: 'LINKED'|'FAILED'|'WAITING',
 *                     tab?: 'opened', accountId?: string, error?: string,
 *                     fresh?: boolean }>}
 */
export async function connectWheelseye({ fresh = false } = {}) {
  // A new Connect replaces any earlier consent: nothing stays armed from a
  // previous attempt. The consent itself is armed later, in the fresh path.
  await clearConnectPending();

  if (!fresh) {
    const ids = (await getTrackedWheelseyeTabs()).slice().reverse(); // newest first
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
    }
  }

  // No usable session (no tab at all, or a tab signed in to another account) →
  // start a clean sign-in instead of sending the user to WheelsEye's Sign out.
  return connectWheelseyeFresh({ fresh });
}

// ── Fresh sign-in ("Add"): link another account without killing this one ───
//
// A WheelsEye token is opaque — there is no refresh and no renewal. Linking a
// second account therefore must NOT use WheelsEye's own "Sign out": that ends
// the FIRST account's session on WheelsEye's server, its token is refused
// (401) from that minute and its trucks go dark.
//
// Instead we clear WheelsEye's data in THIS browser only
// (chrome.browsingData, origin-scoped). WheelsEye's page shows the login form
// again while the already-linked account keeps working on the server — we
// never call a WheelsEye logout endpoint.
//
// This is a purely LOCAL delete, like FleetEdge's clearFleetEdgeSessionAndCloseTabs()
// in fleetedgeLink.js.
const WHEELSEYE_BROWSING_DATA_TYPES = {
  cookies: true,
  localStorage: true,
  indexedDB: true,
  cacheStorage: true,
  serviceWorkers: true,
};

/**
 * "Add" (fresh): clear WheelsEye's browser data, then open a NEW WheelsEye tab
 * for the other account.
 *
 * Why a new tab and not a reload of an existing one: sessionStorage survives
 * chrome.browsingData, so a tab that is already open can still hold the OLD
 * account's session in memory. A brand-new tab has none — it shows the login
 * form and whatever the user signs in there is the account that gets linked.
 *
 * Nothing is read from, or linked out of, an already-open WheelsEye tab.
 * @param {{ fresh?: boolean }} [opts] echo `fresh` in the result when the
 *   caller asked for the "other account" wording.
 * @returns {Promise<{ success: boolean, state: 'WAITING'|'FAILED', tab?: 'opened',
 *                     fresh?: boolean, error?: string }>}
 */
async function connectWheelseyeFresh({ fresh = false } = {}) {
  try {
    await chrome.browsingData.remove(
      { origins: [WHEELSEYE_ORIGIN] },
      { ...WHEELSEYE_BROWSING_DATA_TYPES }
    );
  } catch (err) {
    // Clearing failed: we must NOT fall through to linking (that would link the
    // account the user is already signed in as, and change nothing for them).
    wheelseyeTel.warn('Failed to clear WheelsEye browser data', { error: err.message });
    return {
      success: false,
      state: 'FAILED',
      error: 'Could not clear the WheelsEye sign-in in this browser. Try again.',
    };
  }

  // The data is gone: arm the consent now, just before the new tab opens.
  // Tabs that were already open are blocked — their session predates the wipe.
  await setConnectPending();

  const opened = await openWheelseyeForSignIn();
  if (!opened.success) {
    // No tab opened → no sign-in can happen → leave nothing armed.
    await clearConnectPending();
    return { success: false, state: 'FAILED', error: opened.error };
  }
  wheelseyeTel.info('WheelsEye fresh connect: site data cleared, new tab opened');
  // `fresh` is echoed only when the caller asked for it: the popup words the
  // "other account" message differently from the plain Connect.
  return { success: true, state: 'WAITING', tab: 'opened', fresh };
}
