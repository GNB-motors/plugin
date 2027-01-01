/**
 * WheelsEye Session Reader (ISOLATED World)
 * ──────────────────────────────────────────
 * Receives the live session (`token`, `oId`) intercepted by the MAIN-world
 * wheelseyeSessionSpy.js via window.postMessage, links it to the backend on
 * sign-in, and answers the background worker's READ request for the Connect
 * button.
 *
 * WheelsEye's token is opaque with no embedded expiry and no refresh, so there
 * is no freshness comparison to do (unlike iALERT's epoch prefix): the latest
 * captured token simply wins, and the last-seen `oId` is remembered.
 */

import { showGnbBanner, showGnbCard } from './gnbBanner.js';
import { wheelseyeLinkedBanner, wheelseyeFailureBanner } from '../shared/linkBanners.js';

const WHEELSEYE_ORIGIN = 'https://wheelseye.com';

// Card buttons and the countdown ask the background to act; it decides
// whether this tab is one GNB Edge opened and may be closed.
function sendConnectTabAction(action) {
  try {
    Promise.resolve(chrome.runtime.sendMessage({ type: 'CONNECT_TAB_ACTION', action })).catch(
      () => {}
    );
  } catch {
    // Background worker unavailable
  }
}

function showCard(card) {
  showGnbCard({
    ...card,
    onAction: sendConnectTabAction,
    onCountdownEnd: () => sendConnectTabAction('close'),
  });
}

// The freshest captured session. Token always updates; oId is only known once a
// login response has been seen, so it is kept across token-only updates.
let cachedSession = null;
// Guard so an existing-session token-only capture does not auto-link forever.
let linkedOnce = false;

function mergeCapture(token, oId) {
  const prev = cachedSession || { token: null, oId: null };
  cachedSession = {
    token: token || prev.token,
    oId: oId || prev.oId,
  };
}

window.addEventListener('message', (event) => {
  // Same-window + origin locks: reject frames, cross-window and forged messages.
  if (event.source !== window) return;
  if (event.origin !== WHEELSEYE_ORIGIN) return;
  if (!event.data || event.data.type !== 'WHEELSEYE_INTERCEPT') return;

  const hadOid = Boolean(cachedSession && cachedSession.oId);
  mergeCapture(event.data.token, event.data.oId);

  // Auto-link only when we hold BOTH a token and an oId, and only the first
  // time oId becomes known this page-load (a fresh sign-in). An existing
  // session that only ever yields a token-header waits for the Connect button.
  if (cachedSession.token && cachedSession.oId && (!hadOid || !linkedOnce)) {
    linkedOnce = true;
    forwardSession(cachedSession);
  }
});

/**
 * Link the captured session and tell the user, on this page, how it went.
 * The background answers with linkWheelseyeSession()'s result (never a token).
 */
async function forwardSession(session) {
  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: 'WHEELSEYE_SESSION_CAPTURED', session });
  } catch (err) {
    result = { success: false, error: err?.message || 'GNB Edge is not responding' };
  }
  // No Connect pending: the background declined to link this sign-in. Stay
  // silent — the user didn't ask to connect it, so don't show a banner.
  if (result?.skipped) return;
  if (result?.card) showCard(result.card);
  else if (result?.success) showGnbBanner(wheelseyeLinkedBanner());
  else showGnbBanner(wheelseyeFailureBanner(result));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === 'READ_WHEELSEYE_SESSION') {
    sendResponse({ success: true, session: cachedSession });
    return false; // answered synchronously
  }
  if (message?.type === 'GNB_BANNER' && message.banner) {
    showGnbBanner(message.banner);
    sendResponse({ success: true });
    return false;
  }
  if (message?.type === 'GNB_CARD' && message.card) {
    showCard(message.card);
    sendResponse({ success: true });
    return false;
  }
  return false;
});

// Tell the background this tab can be asked for a session (the extension has no
// permission to list WheelsEye tabs by URL). Tab ids only; no session data.
try {
  Promise.resolve(chrome.runtime.sendMessage({ type: 'WHEELSEYE_TAB_READY' })).catch(() => {});
} catch {
  // Background worker unavailable
}
