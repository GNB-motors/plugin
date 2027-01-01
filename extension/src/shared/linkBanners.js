/**
 * The words GNB Edge shows on a fleet portal tab while it links an account.
 * Shared by the content scripts (automatic link on sign-in) and the service
 * worker (the popup's Connect button), so both paths say exactly the same.
 *
 * Every function returns a showGnbBanner() options object. No tokens here.
 */

const TOO_OLD = 'IALERT_TOKEN_TOO_OLD';

export function ialertWaitingBanner() {
  return {
    tone: 'progress',
    title: 'Sign in to iALERT',
    body: 'GNB Edge connects automatically as soon as you sign in.',
  };
}

export function ialertConnectingBanner() {
  return { tone: 'progress', title: 'Connecting iALERT to GNB Edge…' };
}

/**
 * @param {{ refreshStored?: boolean }} result linkIalertSession() success result
 */
export function ialertLinkedBanner(result) {
  if (result?.refreshStored) {
    return {
      tone: 'ok',
      title: 'iALERT is connected to GNB Edge',
      body: 'Your vehicles appear in GNB within a few minutes. You can close this tab; the connection keeps working.',
      autoHideMs: 15000,
    };
  }
  // Without a stored refresh token nothing is known to renew the session: on
  // 21 Oct the first prod link lapsed at its first expiry (~15 min). Promise
  // only what has been seen to work.
  return {
    tone: 'ok',
    title: 'iALERT is connected to GNB Edge',
    body: "Your vehicles appear in GNB within a few minutes. This sign-in can't renew itself yet: when GNB Edge shows Reconnect needed, sign in to iALERT again.",
    autoHideMs: 20000,
  };
}

/**
 * @param {{ code?: string, error?: string }} result linkIalertSession() failure result
 */
export function ialertFailureBanner(result) {
  const error = String(result?.error || '');
  if (result?.code === TOO_OLD) {
    return {
      tone: 'warn',
      title: 'Sign in to iALERT again',
      body: 'This sign-in is too old to connect. Sign out of iALERT and sign in again; GNB Edge connects automatically.',
    };
  }
  if (/not authenticated|log in first/i.test(error)) {
    return {
      tone: 'warn',
      title: 'Almost there: sign in to GNB Edge',
      body: 'Open the GNB Edge extension, sign in, then press Connect iALERT within 10 minutes.',
    };
  }
  return {
    tone: 'err',
    title: 'Could not connect iALERT',
    body: error || 'Something went wrong. Press Connect iALERT in GNB Edge to try again.',
  };
}

// ─── WheelsEye ───────────────────────────────────────────────────────────────
// WheelsEye's token is opaque with no refresh endpoint, so a link can never
// renew itself on its own: every linked banner is the "reconnect when asked"
// wording (the iALERT no-refresh variant), never the self-renewing one.

export function wheelseyeConnectingBanner() {
  return { tone: 'progress', title: 'Connecting WheelsEye to GNB Edge…' };
}

export function wheelseyeLinkedBanner() {
  return {
    tone: 'ok',
    title: 'WheelsEye is connected to GNB Edge',
    body: "Your vehicles appear in GNB within a few minutes. This sign-in can't renew itself: when GNB Edge shows Reconnect needed, open WheelsEye again.",
    autoHideMs: 20000,
  };
}

/**
 * @param {{ error?: string }} result linkWheelseyeSession() failure result
 */
export function wheelseyeFailureBanner(result) {
  const error = String(result?.error || '');
  if (/not authenticated|log in first/i.test(error)) {
    return {
      tone: 'warn',
      title: 'Almost there: sign in to GNB Edge',
      body: 'Open the GNB Edge extension, sign in, then press Connect WheelsEye within 10 minutes.',
    };
  }
  return {
    tone: 'err',
    title: 'Could not connect WheelsEye',
    body: error || 'Something went wrong. Press Connect WheelsEye in GNB Edge to try again.',
  };
}

export const FLEETEDGE_CLOSE_AFTER_MS = 5000;

/** @param {number|null|undefined} vehicleCount */
export function fleetEdgeLinkedBanner(vehicleCount) {
  const n = Number(vehicleCount) || 0;
  const vehicles =
    n > 0
      ? `${n.toLocaleString('en-IN')} ${n === 1 ? 'vehicle is' : 'vehicles are'} syncing. `
      : '';
  return {
    tone: 'ok',
    title: 'FleetEdge is connected to GNB Edge',
    body: `${vehicles}This tab closes by itself and signs FleetEdge out here, so GNB keeps the connection. You can sign in again any time.`,
    closeAfterMs: FLEETEDGE_CLOSE_AFTER_MS,
  };
}

export function fleetEdgeNoRenewBanner() {
  return {
    tone: 'warn',
    title: "Connected, but it can't renew itself",
    body: 'Sign out of FleetEdge, sign in again, wait for the map to load, then press Connect in GNB Edge.',
  };
}

// ─── Guide / success cards (only on tabs GNB Edge opened) ────────────────────
// Plain words, no tokens. Every function returns a showGnbCard() options
// object that the content script can pass straight through.

/**
 * The card shown while the user signs in on a tab GNB Edge opened.
 * @param {string} portal 'FleetEdge' | 'iALERT' | 'WheelsEye'
 * @param {{ lastStep?: string, warning?: boolean }} [opts]
 *   lastStep overrides step 3 (FleetEdge does not connect by itself);
 *   warning: false drops the "Don't press Sign out" line.
 */
export function connectGuideCard(portal, opts) {
  const { lastStep, warning = true } = opts || {};
  const card = {
    title: `Sign in to ${portal}`,
    art: 'guide',
    steps: [
      { text: `${portal} opened`, state: 'done' },
      { text: 'Sign in on this page', sub: 'Use the account you want to add.', state: 'now' },
      { text: lastStep || 'We connect it and close this tab', state: 'todo' },
    ],
    buttons: [{ label: 'Cancel', action: 'cancel' }],
  };
  if (warning) {
    card.warning = {
      lead: `Don't press Sign out in ${portal}.`,
      text: ' It can disconnect that account from GNB.',
    };
  }
  return card;
}

/**
 * The card shown when the sign-in on our tab was linked.
 * @param {{ portal: string, truckCount?: number, accountName?: string, keepOpen?: boolean }} opts
 */
export function connectDoneCard(opts) {
  const { portal, truckCount, accountName, keepOpen = true } = opts || {};
  const n = Number(truckCount) || 0;
  let body = 'Connected. Its first data reaches GNB within a few minutes.';
  if (n > 0) {
    body = `${n.toLocaleString('en-IN')} ${n === 1 ? 'truck' : 'trucks'}. Their first data reaches GNB within a few minutes.`;
  } else if (accountName) {
    body = `${accountName} is connected. Its first data reaches GNB within a few minutes.`;
  }
  const buttons = [{ label: 'Back to GNB', action: 'close', primary: true }];
  if (keepOpen) buttons.push({ label: 'Keep open', action: 'keep' });
  return {
    title: `${portal} is connected`,
    art: 'done',
    body,
    closeAfterMs: 5000,
    buttons,
  };
}
