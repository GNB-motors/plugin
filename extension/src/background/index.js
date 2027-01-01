/**
 * Service Worker — FleetEdge Fuel Monitor (CWS-Compliant Rewrite)
 * ────────────────────────────────────────────────────────────────
 * All FleetEdge API calls happen on the backend. This service worker:
 *   - Handles extension auth (login/logout with backend)
 *   - Manages FleetEdge token linking via content script → backend
 *   - Polls backend for status updates
 *   - Provides UI state to the popup
 *
 * Removed: tokenCapture (webRequest), fleetedgeApi (scripting.executeScript),
 *          direct FleetEdge API calls, VIN map caching, Manual Query.
 */

import {
  connectFleetEdge,
  getFleetEdgeStatus,
  disconnectFleetEdge,
  disconnectFleetEdgeAccount,
  reconnectFleetEdgeAccount,
  renameFleetEdgeAccount,
  resetNotifiedAccounts,
  pushRotatedRefreshToken,
  completeFleetEdgeLink,
} from './fleetedgeLink.js';
import {
  connectIalert,
  trackIalertTab,
  untrackIalertTab,
  linkIalertSession,
  forwardIalertRotation,
  refreshIalertStatus,
  unlinkIalert,
} from './ialertLink.js';
import {
  connectWheelseye,
  trackWheelseyeTab,
  untrackWheelseyeTab,
  refreshWheelseyeStatus,
  unlinkWheelseye,
  clearConnectPending,
  handleWheelseyeSessionCaptured,
} from './wheelseyeLink.js';
import { readConnectTab, forgetConnectTab, markConnectTabLinked } from '../shared/connectTabs.js';
import { connectGuideCard, connectDoneCard } from '../shared/linkBanners.js';
import {
  processStatus,
  resetDrops,
  handleDropButton,
  handleDropClick,
} from './accountDrops.js';
import { getStorage, setStorage, removeStorage } from './utils.js';
import { getLogs, clearLogs, createLogger } from './logger.js';
import * as logShare from './logShare.js';
import { login, logout, isAuthenticated, backendFetch, fetchStatus } from './backendApi.js';
import {
  startTelemetry,
  record,
  LAYERS,
  createLayerLogger,
  getEvents,
  clearEvents,
  getStats,
  getHealthSnapshot,
  getBreadcrumbs,
} from './telemetry.js';
import { config } from './config.js';

const logger = createLogger('ServiceWorker');
const tlog = createLayerLogger(LAYERS.MESSAGE);
const ialertTel = createLayerLogger(LAYERS.IALERT);
const wheelseyeTel = createLayerLogger(LAYERS.WHEELSEYE);
const taskTel = createLayerLogger(LAYERS.TASK);

// ─── Status Deduplication ────────────────────────────────────────────────────
// Prevents 4 concurrent getFleetEdgeStatus() requests from alarm, startup,
// message handler, and fire-and-forget post-login all hitting backend at once.
const STATUS_CACHE_TTL_MS = 10_000; // 10s
let _statusPromise = null;
let _statusCacheTime = 0;

/**
 * Deduplicating wrapper around getFleetEdgeStatus().
 * Returns a cached result if called within STATUS_CACHE_TTL_MS.
 */
async function getCachedFleetEdgeStatus() {
  const now = Date.now();
  if (_statusPromise && now - _statusCacheTime < STATUS_CACHE_TTL_MS) {
    return _statusPromise;
  }
  _statusCacheTime = now;
  _statusPromise = getFleetEdgeStatus().catch((err) => {
    _statusPromise = null; // Clear on error so next call retries
    throw err;
  });
  return _statusPromise;
}

/** Invalidate the status cache (after connect/disconnect/logout/clear). */
function invalidateStatusCache() {
  _statusPromise = null;
  _statusCacheTime = 0;
}

// ─── TRIGGER_PROCESS cooldown ────────────────────────────────────────────────
// Rate-limit manual "Pull Now" triggers (RL-1). Stored in module scope so the
// cooldown persists for the life of the service worker. A second click inside
// config.TRIGGER_COOLDOWN_MS returns the cached prior result instead of
// re-hitting the backend.
let _lastTriggerAt = 0;
let _lastTriggerResult = null;
function resetTriggerCooldownState() {
  _lastTriggerAt = 0;
  _lastTriggerResult = null;
}

// Initialize telemetry
startTelemetry();

// A worker restart keeps an active sharing window going until it expires.
logShare.resume();

logger.info('FleetEdge Fuel Monitor initialized (CWS-compliant, backend-direct)');

// ─── Status Polling ──────────────────────────────────────────────────────────
// Instead of the extension processing tasks, we just poll backend for status.

// Jitter the poll period ±25% so multiple installs in the same org don't
// hammer the backend (and downstream FleetEdge) on identical minute boundaries
// — FleetEdge WAF would otherwise fingerprint the exact cadence as automation.
const _pollBase = config.STATUS_POLL_INTERVAL_MINUTES;
const _pollPeriodMinutes = _pollBase * (0.75 + Math.random() * 0.5);
chrome.alarms.create('statusPoll', {
  delayInMinutes: 1,
  periodInMinutes: _pollPeriodMinutes,
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'logShare') {
    await logShare.tick();
    return;
  }
  if (alarm.name === 'statusPoll') {
    try {
      const authed = await isAuthenticated();
      if (authed) {
        await getCachedFleetEdgeStatus();
        // iALERT and WheelsEye are polled only when the user has accounts there.
        const store = await getStorage(['ialertAccounts', 'wheelseyeAccounts']);
        if (store.ialertAccounts?.length) {
          await processStatus('ialert', await refreshIalertStatus());
        }
        if (store.wheelseyeAccounts?.length) {
          await processStatus('wheelseye', await refreshWheelseyeStatus());
        }
      }
    } catch {
      // Silently ignore — will retry next cycle
    }
  }
});

// Auto-check FleetEdge status on startup if authenticated
isAuthenticated()
  .then(async (authed) => {
    if (authed) {
      logger.info('Already authenticated — checking FleetEdge status');
      try {
        await getCachedFleetEdgeStatus();
      } catch {
        /* startup check — non-critical, retried by alarm */
      }
    }
  })
  .catch(() => {
    /* guard against isAuthenticated rejection */
  });

// ─── Message Handler ─────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Ignore messages from content scripts that aren't meant for us
  if (message.type === 'READ_FLEETEDGE_TOKEN') return false;

  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      logger.error('Message handler error', err.message);
      sendResponse({ error: err.message });
    });
  return true;
});

// ─── External Message Handler ────────────────────────────────────────────────
// Allows the onboarding flow on app.gnbedge.in (and dev) to detect the
// extension via chrome.runtime.sendMessage(EXTENSION_ID, { type: 'PING' }).
// Only origins listed in manifest "externally_connectable.matches" can reach
// this listener. No authentication state is exposed.
chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'PING') {
    sendResponse({
      ok: true,
      version: chrome.runtime.getManifest().version,
    });
    return;
  }
  sendResponse({ ok: false, error: 'unsupported_message_type' });
});

/** Exact-origin check for content-script messages (no prefix match). */
function isSenderFrom(sender, origin) {
  try {
    return new URL(sender?.url || '').origin === origin;
  } catch {
    return false;
  }
}
const isIalertSender = (sender) => isSenderFrom(sender, 'https://ialert.ashokleyland.com');
const isWheelseyeSender = (sender) => isSenderFrom(sender, 'https://wheelseye.com');
const isFleetEdgeSender = (sender) => isSenderFrom(sender, 'https://fleetedge.home.tatamotors');

/** Which portal a content-script message came from, or null if we don't know. */
function senderProvider(sender) {
  if (isIalertSender(sender)) return 'ialert';
  if (isWheelseyeSender(sender)) return 'wheelseye';
  if (isFleetEdgeSender(sender)) return 'fleetedge';
  return null;
}

/** Our own popup/options page, never a portal page running our content script. */
function isOwnPage(sender) {
  if (sender?.id !== chrome.runtime.id) return false;
  return !(sender?.tab && senderProvider(sender));
}

// A closed tab can no longer be one we opened for connecting.
chrome.tabs.onRemoved.addListener((tabId) => {
  forgetConnectTab(tabId).catch(() => {});
});

// ─── Drop notifications ──────────────────────────────────────────────────────
// "Reconnect" starts the same flow as the popup's Connect for that provider.
function connectForDrop(provider, accountId) {
  if (provider === 'fleetedge') return reconnectFleetEdgeAccount(accountId);
  if (provider === 'ialert') return connectIalert();
  // Reconnect from a notification must not reuse a signed-in WheelsEye session
  // belonging to another account, so it always starts a clean sign-in.
  if (provider === 'wheelseye') return connectWheelseye({ fresh: true });
  return connectWheelseye();
}
chrome.notifications?.onButtonClicked?.addListener?.((id, buttonIndex) => {
  handleDropButton(id, buttonIndex, connectForDrop).catch(() => {});
});
chrome.notifications?.onClicked?.addListener?.((id) => {
  handleDropClick(id).catch(() => {});
});

/**
 * Card for a sign-in tab we opened. A tab the user opened gets nothing.
 * After the portal navigates we show the success card again, never the guide:
 * the sign-in is already used up.
 */
async function sendTabCard(sender, provider, portal) {
  const tabId = sender?.tab?.id;
  const entry = await readConnectTab(tabId);
  if (!entry || entry.provider !== provider) return;
  let card;
  if (entry.linked) {
    // FleetEdge never gets "Keep open": an open portal page would renew the login.
    if (provider === 'fleetedge') return;
    card = connectDoneCard({ ...entry.linked, keepOpen: true });
  } else if (provider === 'fleetedge') {
    card = connectGuideCard(portal, {
      lastStep: 'Open GNB Edge and press Connect',
      warning: false,
    });
  } else {
    card = connectGuideCard(portal);
  }
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'GNB_CARD', card });
  } catch {
    // best effort: the popup still explains what to do
  }
}

// A closed tab can no longer be asked for an iALERT session.
chrome.tabs.onRemoved.addListener((tabId) => {
  untrackIalertTab(tabId).catch(() => {});
});
// A closed tab can no longer be asked for a WheelsEye session.
chrome.tabs.onRemoved.addListener((tabId) => {
  untrackWheelseyeTab(tabId).catch(() => {});
});

async function handleMessage(message, sender) {
  switch (message.type) {
    case 'LOGIN': {
      const { emailOrMobile, password } = message;
      if (!emailOrMobile || !password) throw new Error('Email/mobile and password are required');
      tlog.info('Login requested');
      const result = await login(emailOrMobile, password);
      // Consent and logs belong to one person: a new sign-in never inherits a
      // sharing window, and a different user starts with an empty log.
      await logShare.stop();
      const userId = String(result.user?._id || result.user?.id || '');
      const { logOwner } = await getStorage(['logOwner']);
      if (!userId || logOwner !== userId) await clearLogs();
      await setStorage({ logOwner: userId });
      // Fire-and-forget status check (getCached handles errors internally)
      getCachedFleetEdgeStatus().catch(() => {});
      return { success: true, user: result.user };
    }

    case 'LOGOUT': {
      tlog.info('Logout requested');
      await logShare.stop();
      await logout();
      resetTriggerCooldownState();
      invalidateStatusCache();
      await resetDrops();
      chrome.action.setBadgeText({ text: '' });
      return { success: true };
    }

    case 'GET_AUTH_STATUS': {
      const store = await getStorage(['authToken', 'authUser']);
      return {
        authenticated: !!store.authToken,
        user: store.authUser || null,
      };
    }

    case 'GET_STATUS': {
      const store = await getStorage([
        'authToken',
        'authUser',
        'backendUrl',
        'fleetEdgeAccounts',
        'fleetEdgePull',
      ]);

      const cachedFe = {
        accounts: store.fleetEdgeAccounts || [],
        pull: store.fleetEdgePull || {},
      };

      // Parallel fetch: backend status + FleetEdge status if authenticated
      const [backendStatus, feStatus] = await Promise.all([
        store.authToken
          ? fetchStatus()
              .then((r) => r.data)
              .catch(() => null)
          : Promise.resolve(null),
        store.authToken
          ? getCachedFleetEdgeStatus().catch(() => cachedFe)
          : Promise.resolve(cachedFe),
      ]);

      // A failed backend status must not be reported as "0 of everything".
      const metrics = backendStatus
        ? {
            pending: backendStatus.pending ?? 0,
            inProgress: backendStatus.inProgress ?? 0,
            completed: backendStatus.completed ?? 0,
            flagged: backendStatus.flagged ?? 0,
            noData: backendStatus.noData ?? 0,
          }
        : null;

      return {
        authenticated: !!store.authToken,
        user: store.authUser || null,
        backendUrl: store.backendUrl || null,
        fleetEdge: {
          accounts: feStatus.accounts || [],
          error: feStatus.error || null,
          pull: {
            lastRunAt: feStatus.pull?.lastRunAt || backendStatus?.pullStatus?.lastRunAt || null,
            nextRunAt: feStatus.pull?.nextRunAt || backendStatus?.pullStatus?.nextRunAt || null,
            pullingNow: (backendStatus?.inProgress ?? 0) > 0,
          },
        },
        metrics,
        backendStatus,
      };
    }

    case 'SET_BACKEND_URL': {
      if (!message.url) throw new Error('URL is required');
      // Validate URL format before storing
      try {
        new URL(message.url);
      } catch {
        throw new Error('Invalid URL format');
      }
      await setStorage({ backendUrl: message.url });
      invalidateStatusCache();
      logger.info(`Backend URL updated: ${message.url}`);
      return { success: true };
    }

    // ─── FleetEdge Connection ──────────────────────────────────────────

    case 'CONNECT_FLEETEDGE': {
      tlog.info('FleetEdge connect requested');
      invalidateStatusCache();
      // G-1: pass tabId if popup supplied one from the tab picker (second-pass connect).
      const result = await connectFleetEdge({ tabId: message.tabId || null });
      return result;
    }

    case 'DISCONNECT_FLEETEDGE': {
      tlog.info('FleetEdge disconnect all requested');
      const result = await disconnectFleetEdge();
      invalidateStatusCache();
      return result;
    }

    case 'RECONNECT_ACCOUNT': {
      const { accountId } = message;
      if (!accountId) throw new Error('accountId is required');
      tlog.info('FleetEdge account reconnect requested', { accountId });
      invalidateStatusCache();
      const result = await reconnectFleetEdgeAccount(accountId);
      return result;
    }

    case 'DISCONNECT_ACCOUNT': {
      const { accountId } = message;
      if (!accountId) throw new Error('accountId is required');
      tlog.info('FleetEdge account disconnect requested', { accountId });
      const result = await disconnectFleetEdgeAccount(accountId);
      invalidateStatusCache();
      return result;
    }

    case 'RENAME_ACCOUNT': {
      const { accountId, friendlyName } = message;
      if (!accountId || !friendlyName) throw new Error('accountId and friendlyName are required');
      return renameFleetEdgeAccount(accountId, friendlyName);
    }

    case 'GET_FLEETEDGE_STATUS': {
      const status = await getCachedFleetEdgeStatus();
      return status;
    }

    case 'FLEETEDGE_LINK_DONE': {
      // The FleetEdge tab's "connected, closing in 5 s" countdown ended.
      // completeFleetEdgeLink() only acts when a link just asked for it.
      if (sender.id !== chrome.runtime.id || !isFleetEdgeSender(sender)) {
        return { success: false, error: 'Invalid sender' };
      }
      return completeFleetEdgeLink();
    }

    case 'FLEETEDGE_TAB_READY': {
      // A FleetEdge page loaded. Only a tab we opened gets the guide card, and
      // only while no link has been made on it.
      if (sender.id !== chrome.runtime.id || !isFleetEdgeSender(sender)) {
        return { success: false, error: 'Invalid sender' };
      }
      await sendTabCard(sender, 'fleetedge', 'FleetEdge');
      return { success: true };
    }

    case 'FLEETEDGE_REFRESH_ROTATED': {
      // Content script intercepted a browser-side refresh-token rotation.
      // Single-use tokens: push it so the backend's copy stays current.
      return pushRotatedRefreshToken(message.fleetId, message.refreshToken);
    }

    // ─── iALERT Connection ──────────────────────────────────────────

    case 'IALERT_SESSION_CAPTURED': {
      // Verify sender is our extension
      if (sender.id !== chrome.runtime.id) {
        ialertTel.warn('IALERT_SESSION_CAPTURED rejected: wrong sender id');
        return { success: false, error: 'Invalid sender' };
      }
      // Verify sender is from iALERT origin
      if (!isIalertSender(sender)) {
        ialertTel.warn('IALERT_SESSION_CAPTURED rejected: wrong origin');
        return { success: false, error: 'Invalid origin' };
      }
      tlog.info('iALERT session captured');
      const linked = await linkIalertSession(message.session);
      if (linked.success) {
        try {
          chrome.notifications.create('gnb-ialert-linked', {
            type: 'basic',
            iconUrl: 'icons/icon48.png',
            title: 'iALERT connected',
            message: linked.refreshStored
              ? 'GNB Edge is now receiving your iALERT vehicles. You can close the iALERT tab.'
              : 'GNB Edge is now receiving your iALERT vehicles. When the extension shows Reconnect needed, sign in to iALERT again.',
          });
        } catch {
          // notifications are a convenience only
        }
      }
      // Only a tab we opened gets the closing card and countdown.
      if (linked.success && (await readConnectTab(sender.tab?.id))) {
        const done = {
          portal: 'iALERT',
          accountName: linked.accountName || null,
          truckCount: linked.vehicleCount,
        };
        await markConnectTabLinked(sender.tab?.id, done);
        return { ...linked, card: connectDoneCard(done) };
      }
      return linked;
    }

    case 'IALERT_TAB_READY': {
      // An iALERT page loaded: remember its tab so Connect can ask it later.
      if (sender.id !== chrome.runtime.id || !isIalertSender(sender)) {
        return { success: false, error: 'Invalid sender' };
      }
      await trackIalertTab(sender.tab?.id);
      await sendTabCard(sender, 'ialert', 'iALERT');
      return { success: true };
    }

    case 'IALERT_TOKEN_ROTATED': {
      // Verify sender is our extension
      if (sender.id !== chrome.runtime.id) {
        ialertTel.warn('IALERT_TOKEN_ROTATED rejected: wrong sender id');
        return { success: false, error: 'Invalid sender' };
      }
      // Verify sender is from iALERT origin
      if (!isIalertSender(sender)) {
        ialertTel.warn('IALERT_TOKEN_ROTATED rejected: wrong origin');
        return { success: false, error: 'Invalid origin' };
      }
      tlog.info('iALERT token rotated');
      return forwardIalertRotation({ token: message.token, refreshToken: message.refreshToken });
    }

    case 'IALERT_ENABLE': {
      tlog.info('iALERT connect requested');
      return connectIalert();
    }

    case 'IALERT_STATUS': {
      const status = await refreshIalertStatus();
      return {
        enabled: true,
        accounts: status.accounts || [],
        error: status.success ? null : status.error,
        errorStatus: status.success ? null : status.errorStatus,
      };
    }

    case 'IALERT_UNLINK': {
      tlog.info('iALERT unlink requested');
      return unlinkIalert(message.accountId || null);
    }

    // ─── WheelsEye Connection ───────────────────────────────────────────

    case 'WHEELSEYE_SESSION_CAPTURED': {
      if (sender.id !== chrome.runtime.id) {
        wheelseyeTel.warn('WHEELSEYE_SESSION_CAPTURED rejected: wrong sender id');
        return { success: false, error: 'Invalid sender' };
      }
      if (!isWheelseyeSender(sender)) {
        wheelseyeTel.warn('WHEELSEYE_SESSION_CAPTURED rejected: wrong origin');
        return { success: false, error: 'Invalid origin' };
      }
      // Consent gate: only link a sign-in the user actually asked to connect
      // (Connect pressed within the last few minutes, and not from a tab that
      // was already open). Any other WheelsEye sign-in is ignored — never
      // silently ship a token nobody asked to share.
      const linked = await handleWheelseyeSessionCaptured(sender.tab?.id, message.session);
      if (linked.success) {
        try {
          chrome.notifications.create('gnb-wheelseye-linked', {
            type: 'basic',
            iconUrl: 'icons/icon48.png',
            title: 'WheelsEye connected',
            message:
              'GNB Edge is now receiving your WheelsEye vehicles. When the extension shows Reconnect needed, open WheelsEye again.',
          });
        } catch {
          // notifications are a convenience only
        }
      }
      // Only a tab we opened gets the closing card and countdown.
      if (linked.success && (await readConnectTab(sender.tab?.id))) {
        const done = {
          portal: 'WheelsEye',
          accountName: linked.accountName || null,
          truckCount: linked.vehicleCount,
        };
        await markConnectTabLinked(sender.tab?.id, done);
        return { ...linked, card: connectDoneCard(done) };
      }
      return linked;
    }

    case 'WHEELSEYE_TAB_READY': {
      if (sender.id !== chrome.runtime.id || !isWheelseyeSender(sender)) {
        return { success: false, error: 'Invalid sender' };
      }
      await trackWheelseyeTab(sender.tab?.id);
      await sendTabCard(sender, 'wheelseye', 'WheelsEye');
      return { success: true };
    }

    case 'WHEELSEYE_ENABLE': {
      tlog.info('WheelsEye connect requested');
      // fresh: true = "Add" → clear WheelsEye's browser data first so the
      // other account can sign in without signing the first one out.
      return connectWheelseye({ fresh: message.fresh === true });
    }

    case 'WHEELSEYE_STATUS': {
      const status = await refreshWheelseyeStatus();
      return {
        enabled: true,
        accounts: status.accounts || [],
        error: status.success ? null : status.error,
        errorStatus: status.success ? null : status.errorStatus,
      };
    }

    case 'WHEELSEYE_UNLINK': {
      tlog.info('WheelsEye unlink requested');
      return unlinkWheelseye(message.accountId || null);
    }

    // ─── Trigger backend processing (optional manual trigger) ──────────

    case 'TRIGGER_PROCESS': {
      // Server-side cooldown: refuse repeat triggers inside TRIGGER_COOLDOWN_MS
      // so popup-spam (RL-1) can't fan out to backend → FleetEdge WAF.
      const nowMs = Date.now();
      const sinceLast = nowMs - _lastTriggerAt;
      if (sinceLast < config.TRIGGER_COOLDOWN_MS) {
        const retryInMs = config.TRIGGER_COOLDOWN_MS - sinceLast;
        taskTel.warn('Manual process trigger rejected (cooldown)', { retryInMs });
        if (_lastTriggerResult) {
          return { ..._lastTriggerResult, cached: true, retryInMs };
        }
        return { success: false, error: 'cooldown', retryInMs };
      }
      _lastTriggerAt = nowMs;
      taskTel.info('Manual process trigger requested');
      try {
        const response = await backendFetch('/fleetedge/process-tasks', { method: 'POST' });
        const data = await response.json();
        taskTel.info('Process trigger completed', {
          tasksProcessed: data.data?.tasksProcessed,
          results: data.data?.results?.length,
        });
        _lastTriggerResult = { success: true, result: data.data };
        return _lastTriggerResult;
      } catch (err) {
        taskTel.error('Process trigger failed', { error: err.message });
        // Don't cache failures — let the next call (after cooldown) retry fresh.
        _lastTriggerResult = null;
        return { success: false, error: err.message };
      }
    }

    // ─── Logs ──────────────────────────────────────────────────────────

    case 'GET_LOGS': {
      const logs = await getLogs(message.limit || 100);
      return { logs };
    }

    case 'CLEAR_LOGS': {
      await clearLogs();
      return { success: true };
    }

    // ─── Log sharing (Get help) ────────────────────────────────────────

    case 'LOG_SHARE_START': {
      if (!isOwnPage(sender)) return { success: false, error: 'Invalid sender' };
      return logShare.start();
    }

    case 'LOG_SHARE_STOP': {
      if (!isOwnPage(sender)) return { success: false, error: 'Invalid sender' };
      return logShare.stop();
    }

    case 'LOG_SHARE_STATUS': {
      if (!isOwnPage(sender)) return { success: false, error: 'Invalid sender' };
      return logShare.status();
    }

    // ─── Data Management ───────────────────────────────────────────────

    case 'CLEAR_ALL': {
      // G-3: Remove the full explicit set of storage keys so no residue is
      // left when a shared Chrome profile switches users. Using an explicit
      // list is intentional — safer than a runtime enumerate-and-clear approach.
      // Local only. The org's FleetEdge link on the backend is shared by every
      // user and feeds the whole fleet; clearing one browser (a shared Chrome
      // switching users) used to revoke it and stop the data (prod BD
      // 2026-10-09). Disconnecting stays an explicit popup action.

      invalidateStatusCache();
      resetTriggerCooldownState();

      // G-3: Reset in-memory notification set so the next user's session starts clean.
      resetNotifiedAccounts();
      await resetDrops();
      await logShare.stop();
      await clearLogs();

      await removeStorage([
        'authToken',
        'authUser',
        'backendUrl',
        'fleetEdgeAccounts',
        'fleetEdgePull',
        'fleetEdgeStatus',
        'metrics',
        '_lastTriggerAt',
        // iALERT: link metadata + cached account rows belong to this GNB user.
        'ialertMeta',
        'ialertAccounts',
        // WheelsEye: same — per-GNB-user link metadata + cached account rows.
        'wheelseyeMeta',
        'wheelseyeAccounts',
      ]);
      // G-3: Explicitly clear badge text (disconnectFleetEdge may not run if backend
      // call fails, so we force-clear here).
      chrome.action.setBadgeText({ text: '' });
      logger.info('All data cleared');
      return { success: true };
    }

    // ─── Guide card buttons on a sign-in tab we opened ────────────────────
    case 'CONNECT_TAB_ACTION': {
      const provider = senderProvider(sender);
      const tabId = sender?.tab?.id;
      const action = message.action;
      const entry = await readConnectTab(tabId);
      // Only ever act on the tab that sent this, and only if we opened it.
      if (sender.id !== chrome.runtime.id || !provider || !entry || entry.provider !== provider) {
        return { success: false, error: 'Not a GNB Edge tab' };
      }
      if (!['close', 'keep', 'cancel'].includes(action)) {
        return { success: false, error: 'Unknown action' };
      }
      // FleetEdge after a link: the shared sign-in must be cleared whichever
      // button it was, or an open portal page renews the login behind our back.
      // Before a link there is nothing to clear: Cancel just closes the tab.
      if (provider === 'fleetedge' && entry.linked) {
        await forgetConnectTab(tabId);
        return completeFleetEdgeLink();
      }
      if (action === 'cancel' && provider === 'wheelseye') {
        await clearConnectPending();
      }
      await forgetConnectTab(tabId);
      if (action === 'keep') return { success: true, kept: true };
      // Close the tab only. Portal data is never cleared here: that would
      // sign the account out.
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // the user already closed it
      }
      return { success: true, closed: true };
    }

    // ─── LEMU Telemetry Messages ─────────────────────────────────────────
    case 'GET_TELEMETRY': {
      tlog.debug('Querying telemetry events');
      const events = await getEvents(message.filters || {});
      return { events };
    }

    case 'GET_TELEMETRY_STATS': {
      const stats = await getStats();
      return { stats };
    }

    case 'GET_HEALTH': {
      const health = await getHealthSnapshot();
      return { health };
    }

    case 'GET_BREADCRUMBS': {
      return { breadcrumbs: getBreadcrumbs() };
    }

    case 'CLEAR_TELEMETRY': {
      await clearEvents();
      tlog.info('Telemetry cleared');
      return { success: true };
    }

    case 'FLUSH_TELEMETRY': {
      record(LAYERS.MESSAGE, 'INFO', 'Manual flush triggered');
      return { success: true };
    }

    default:
      throw new Error(`Unknown message type: ${message.type}`);
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    logger.info('Extension installed');
    chrome.action.setBadgeText({ text: '?' });
    chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  } else if (details.reason === 'update') {
    logger.info(`Extension updated to ${chrome.runtime.getManifest().version}`);
  }
});
