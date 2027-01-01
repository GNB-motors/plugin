/**
 * One flat list of every connected account, whatever portal it comes from.
 * Pure: no chrome, no React. Anything the backend did not send stays null, so
 * the screens never have to guess a number.
 */
import {
  ialertBadge,
  ialertAccountName,
  ialertPlanNote,
  describeIalertProblem,
} from './ialertModel.js';
import {
  wheelseyeBadge,
  wheelseyeAccountName,
  describeWheelseyeProblem,
} from './wheelseyeModel.js';
import { ago } from './time.js';
import { deriveAccountStatus } from '../background/utils.js';

export const PORTALS = {
  fleetedge: 'Tata FleetEdge',
  ialert: 'Ashok Leyland iALERT',
  wheelseye: 'WheelsEye',
};

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * A portal can stay signed in long after its data feed dies, so an account
 * that has sent nothing for a day is not "sending data" — it has gone quiet.
 */
export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;

function isQuiet(lastDataAt, now) {
  if (!lastDataAt) return false;
  const t = new Date(lastDataAt).getTime();
  return Number.isFinite(t) && now - t > QUIET_AFTER_MS;
}

/** "64 trucks", or null when the backend sent no count. */
export function formatTrucks(n) {
  if (n == null) return null;
  return `${n.toLocaleString('en-IN')} ${n === 1 ? 'truck' : 'trucks'}`;
}

/** "27 Dec", or null when the date is missing or unreadable. */
export function formatDay(iso) {
  if (!iso) return null;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  return t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function dropReason(row, portal) {
  if (row?.accountStatus === 'DISABLED') return 'Disabled by admin';
  if (row?.lastErrorMessage) return String(row.lastErrorMessage);
  return `Signed out of ${portal}`;
}

function fleetEdgeState(acc, now) {
  if (acc?.accountStatus === 'DISABLED') return 'broken';
  // Same rule as the badge and the drop notifications, so the popup never
  // disagrees with what the extension already told the user.
  if (deriveAccountStatus(acc, now) === 'expired') return 'broken';
  if (!acc?.lastPullAt) return 'waiting';
  return isQuiet(acc.lastPullAt, now) ? 'quiet' : 'ok';
}

function portalState(row, badge, now) {
  if (row?.accountStatus === 'DISABLED') return 'broken';
  if (badge.tone === 'crit') return 'broken';
  if (badge.tone !== 'ok') return 'waiting'; // Renewing or unknown: never claim it is sending.
  if (!row?.lastDataAt) return 'waiting';
  return isQuiet(row.lastDataAt, now) ? 'quiet' : 'ok';
}

function fromFleetEdge(fe, now) {
  return (fe?.accounts || []).map((acc) => {
    const state = fleetEdgeState(acc, now);
    return {
      provider: 'fleetedge',
      id: acc.accountId,
      name: acc.friendlyName || acc.fleetId || 'FleetEdge account',
      trucks: num(acc.vehicleCount),
      lastDataAt: acc.lastPullAt || null,
      state,
      disabled: acc?.accountStatus === 'DISABLED',
      reason: state === 'broken' ? dropReason(acc, PORTALS.fleetedge) : null,
      details: {
        portal: PORTALS.fleetedge,
        lastKind: 'checked',
        nextCheckAt: fe?.pull?.nextRunAt || null,
        signInByAt: acc.refreshExpiresAt || null,
        note: null,
        lastErrorMessage: acc.lastErrorMessage || null,
      },
    };
  });
}

function fromIalert(reply, now) {
  return (reply?.accounts || []).map((row) => {
    const state = portalState(row, ialertBadge(row), now);
    return {
      provider: 'ialert',
      id: row.accountId,
      name: ialertAccountName(row),
      trucks: num(row.vehicleCount),
      lastDataAt: row.lastDataAt || null,
      state,
      disabled: row?.accountStatus === 'DISABLED',
      reason: state === 'broken' ? dropReason(row, PORTALS.ialert) : null,
      details: {
        portal: PORTALS.ialert,
        lastKind: 'data',
        nextCheckAt: null,
        signInByAt: null,
        note: ialertPlanNote(row.plan),
        lastErrorMessage: row.lastErrorMessage || null,
      },
    };
  });
}

function fromWheelseye(reply, now) {
  return (reply?.accounts || []).map((row) => {
    const state = portalState(row, wheelseyeBadge(row), now);
    return {
      provider: 'wheelseye',
      id: row.accountId,
      name: wheelseyeAccountName(row),
      trucks: num(row.vehicleCount),
      lastDataAt: row.lastDataAt || null,
      state,
      disabled: row?.accountStatus === 'DISABLED',
      reason: state === 'broken' ? dropReason(row, PORTALS.wheelseye) : null,
      details: {
        portal: PORTALS.wheelseye,
        lastKind: 'data',
        nextCheckAt: null,
        signInByAt: null,
        note: null,
        lastErrorMessage: row.lastErrorMessage || null,
      },
    };
  });
}

function providerStatus(reply) {
  if (reply === undefined || reply === null) return 'loading';
  return reply.error ? 'error' : 'ready';
}

function problemText(key, reply) {
  if (key === 'ialert') return describeIalertProblem(reply.errorStatus, reply.error);
  if (key === 'wheelseye') return describeWheelseyeProblem(reply.errorStatus, reply.error);
  return String(reply.error);
}

/** The second line of a list row. */
export function rowMeta(account, now = Date.now()) {
  const trucks = formatTrucks(account.trucks);
  if (account.state === 'broken') return [account.reason, trucks].filter(Boolean).join(' · ');
  if (account.state === 'quiet') {
    const day = formatDay(account.lastDataAt);
    const stale = day ? `no new data since ${day}` : `no new data ${ago(account.lastDataAt, now)}`;
    return [trucks, stale].filter(Boolean).join(' · ');
  }
  const when = account.lastDataAt ? ago(account.lastDataAt, now) : null;
  const data = when
    ? `${account.details.lastKind === 'checked' ? 'checked' : 'data'} ${when}`
    : 'waiting for first data';
  return [trucks, data].filter(Boolean).join(' · ');
}

/** The status line on the account screen. */
export function statusLine(account) {
  if (account.state === 'broken') return account.reason;
  if (account.state === 'quiet') {
    const day = formatDay(account.lastDataAt);
    return day ? `No new data since ${day}` : 'No new data';
  }
  if (account.state === 'waiting') return 'Waiting for first data';
  return 'Sending data';
}

function heroText(kind, ctx) {
  const { broken, quiet, trucks, accountCount, newest, problem } = ctx;
  switch (kind) {
    case 'loading':
      return { headline: 'Checking your accounts…', lines: ['One moment.'] };
    case 'offline':
      return {
        headline: "Can't check everything",
        lines: [problem || 'Some accounts could not be checked. Try again in a minute.'],
      };
    case 'empty':
      return {
        headline: 'No accounts connected yet',
        lines: ['Connect an account to start getting data.'],
      };
    case 'good': {
      const lines = [];
      const t = formatTrucks(trucks);
      if (t) lines.push(`${t} from ${plural(accountCount, 'account', 'accounts')}`);
      if (newest) {
        const word = newest.details.lastKind === 'checked' ? 'Newest check' : 'Newest data';
        lines.push(`${word} ${ago(newest.lastDataAt, ctx.now)}`);
      }
      return { headline: 'Everything is sending data', lines };
    }
    case 'quiet': {
      // The stalest account, so the line stays true for every quiet account.
      const day = formatDay(quiet[0].lastDataAt);
      return {
        headline: `${plural(quiet.length, 'account has', 'accounts have')} gone quiet`,
        lines: [`Signed in, but no new data${day ? ` since ${day}` : ''}.`],
      };
    }
    default: {
      if (broken.length === 0) {
        return {
          headline: 'Waiting for first data',
          lines: [
            `${plural(accountCount, 'account', 'accounts')} connected.`,
            'No data has arrived yet.',
          ],
        };
      }
      const b = broken[0];
      const stopped = b.trucks != null ? `${formatTrucks(b.trucks)} stopped` : 'Data stopped';
      const day = formatDay(b.lastDataAt);
      const hint =
        b.reason === 'Disabled by admin'
          ? 'Ask an owner or manager to enable it.'
          : 'Sign in again to bring them back.';
      return {
        headline: `${plural(broken.length, 'account needs', 'accounts need')} you`,
        lines: [`${stopped}${day ? ` on ${day}` : ''}.`, hint],
      };
    }
  }
}

/**
 * @param {{ fleetEdge?: object, ialert?: object, wheelseye?: object, now?: number }} input
 *   Each provider reply is the raw background answer; `undefined` means "not
 *   asked yet". A reply with `error` marks that provider failed, and the other
 *   providers still list their accounts.
 */
export function buildAccountsModel({ fleetEdge, ialert, wheelseye, now = Date.now() } = {}) {
  const groups = [
    { key: 'fleetedge', status: providerStatus(fleetEdge), rows: fromFleetEdge(fleetEdge, now) },
    { key: 'ialert', status: providerStatus(ialert), rows: fromIalert(ialert, now) },
    { key: 'wheelseye', status: providerStatus(wheelseye), rows: fromWheelseye(wheelseye, now) },
  ];
  const all = groups.flatMap((g) => g.rows);
  const broken = all.filter((a) => a.state === 'broken');
  const quiet = all
    .filter((a) => a.state === 'quiet')
    .sort((a, b) => new Date(a.lastDataAt) - new Date(b.lastDataAt));
  const waiting = all.filter((a) => a.state === 'waiting');
  const ok = all.filter((a) => a.state === 'ok');
  // Broken first, then quiet, then waiting, then the ones still sending —
  // with disabled-by-admin rows last among the broken ones, since only an
  // owner or manager can bring those back.
  const brokenOrdered = [...broken.filter((a) => !a.disabled), ...broken.filter((a) => a.disabled)];
  const accounts = [...brokenOrdered, ...quiet, ...waiting, ...ok];
  const failed = groups.filter((g) => g.status === 'error');
  const loading = groups.some((g) => g.status === 'loading');

  const known = all.filter((a) => a.trucks != null);
  const trucks = known.length ? known.reduce((n, a) => n + a.trucks, 0) : null;

  const newest = ok.reduce(
    (best, a) => (!best || new Date(a.lastDataAt) > new Date(best.lastDataAt) ? a : best),
    null
  );

  let kind;
  if (broken.length) kind = 'needsYou';
  else if (failed.length) kind = 'offline';
  else if (loading) kind = 'loading';
  else if (all.length === 0) kind = 'empty';
  else if (quiet.length) kind = 'quiet';
  else if (ok.length === all.length) kind = 'good';
  else kind = 'needsYou';

  const replies = { fleetedge: fleetEdge, ialert, wheelseye };
  const problem = failed.length ? problemText(failed[0].key, replies[failed[0].key]) : null;
  const text = heroText(kind, {
    broken: brokenOrdered,
    quiet,
    trucks,
    accountCount: all.length,
    newest,
    problem,
    now,
  });

  return {
    accounts,
    summary: {
      kind,
      headline: text.headline,
      lines: text.lines,
      problem,
      accountCount: all.length,
      trucks,
      brokenCount: broken.length,
      quietCount: quiet.length,
      waitingCount: waiting.length,
      newestAt: newest ? newest.lastDataAt : null,
      newestKind: newest ? newest.details.lastKind : null,
      failedProviders: failed.map((g) => g.key),
    },
  };
}
