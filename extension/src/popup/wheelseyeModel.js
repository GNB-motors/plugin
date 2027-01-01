/**
 * WheelsEye popup view-model — pure helpers over GET /extension/wheelseye/status
 * rows: { accountId, externalAccountId, friendlyName, accountStatus, status,
 *         vehicleCount, lastDataAt, lastErrorMessage, … }
 *
 * Simpler than iALERT: WheelsEye has no plan/subscription and no self-renew
 * (opaque token, no refresh), so the only states are Connected / Reconnect
 * needed / Disabled.
 */

/**
 * One badge per WheelsEye row. The account's admin state wins over the session
 * state. WheelsEye sessions carry no expiry time, so none is shown, and there
 * is never a "Renewing" state (no refresh).
 * @returns {{ label: string, tone: 'ok' | 'warn' | 'crit' | 'muted' }}
 */
export function wheelseyeBadge(row) {
  if (row?.accountStatus === 'DISABLED') return { label: 'Disabled by admin', tone: 'muted' };
  if (row?.accountStatus === 'AUTH_FAILED') return { label: 'Reconnect needed', tone: 'crit' };
  if (row?.status === 'NEEDS_REAUTH') return { label: 'Reconnect needed', tone: 'crit' };
  if (row?.status === 'ACTIVE') return { label: 'Connected', tone: 'ok' };
  return { label: 'Unknown', tone: 'muted' };
}

/** The account's name as a person would say it. */
export function wheelseyeAccountName(row) {
  if (row?.friendlyName) return row.friendlyName;
  if (row?.externalAccountId) return `WheelsEye account ${row.externalAccountId}`;
  return 'WheelsEye account';
}

/**
 * Turn a failed status call into one sentence the user can act on.
 * @param {number|null|undefined} status HTTP status from the GNB backend, if any
 * @param {string|undefined} message the raw error message
 */
export function describeWheelseyeProblem(status, message) {
  const m = String(message || '');
  if (status === 404) {
    return "Your GNB server doesn't support WheelsEye yet. Ask GNB support to enable the WheelsEye update.";
  }
  if (status === 401 || /not authenticated|log in first/i.test(m)) {
    return 'Sign in to GNB in this extension first, then try again.';
  }
  if (status === 403) {
    return 'Your GNB role cannot manage WheelsEye. Ask an owner or manager.';
  }
  if (status === 429) return 'Too many requests right now. Wait a minute, then press Retry.';
  if (status >= 500) return 'The GNB server had a problem. Press Retry in a minute.';
  if (/failed to fetch|network|timeout|timed out|unreachable|abort/i.test(m)) {
    return "Can't reach the GNB server. Check your internet, then press Retry.";
  }
  return m || 'Something went wrong. Press Retry.';
}

/**
 * One sentence for the result of the popup's Connect WheelsEye
 * (background connectWheelseye()).
 * @param {{ success?: boolean, state?: string, tab?: string, error?: string,
 *           fresh?: boolean } | null | undefined} res
 * @returns {{ text: string, kind: 'ok'|'err'|'' }}
 */
export function describeConnectResult(res) {
  switch (res?.state) {
    case 'LINKED':
      return {
        text: "WheelsEye connected ✓ It can't renew itself: open WheelsEye again when it shows Reconnect needed.",
        kind: 'ok',
      };
    case 'WAITING':
      // Fresh = "Add" / "Use a different account": WheelsEye's browser data was
      // cleared, so the login form is waiting for the other account. The
      // already-linked account keeps working.
      if (res.fresh) {
        return { text: 'WheelsEye is open. Sign in with the other account.', kind: '' };
      }
      return { text: 'WheelsEye is open. Sign in there and GNB Edge connects by itself.', kind: '' };
    default:
      return {
        text: describeWheelseyeProblem(null, res?.error) || 'Could not connect WheelsEye',
        kind: 'err',
      };
  }
}
