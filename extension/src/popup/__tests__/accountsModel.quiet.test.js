import { describe, it, expect } from 'vitest';
import { buildAccountsModel, rowMeta, statusLine, QUIET_AFTER_MS } from '../accountsModel.js';

const NOW = new Date('2026-12-27T10:00:00Z').getTime();
const DAY = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

const build = (input) => buildAccountsModel({ now: NOW, ...input });

const ok = (id, name) => ({
  accountId: id,
  friendlyName: name,
  status: 'ACTIVE',
  vehicleCount: 10,
  lastDataAt: iso(NOW - 5 * 60000),
});

describe('quiet accounts', () => {
  it('marks a signed-in account with no data for a day as quiet, not ok', () => {
    const { accounts, summary } = build({
      fleetEdge: { accounts: [], pull: {} },
      ialert: {
        accounts: [
          { ...ok('ia1', 'Quiet Depot'), vehicleCount: 14, lastDataAt: iso(NOW - 5 * DAY) },
        ],
      },
      wheelseye: { accounts: [] },
    });
    expect(accounts[0].state).toBe('quiet');
    expect(summary.kind).toBe('quiet');
    expect(summary.headline).toBe('1 account has gone quiet');
    expect(summary.lines).toEqual(['Signed in, but no new data since 22 Dec.']);
    expect(rowMeta(accounts[0], NOW)).toBe('14 trucks · no new data since 22 Dec');
    expect(statusLine(accounts[0])).toBe('No new data since 22 Dec');
    expect(summary.headline).not.toMatch(/Everything is sending data/);
  });

  it('keeps an account that is just under a day old as sending', () => {
    const { accounts, summary } = build({
      fleetEdge: { accounts: [], pull: {} },
      ialert: {
        accounts: [{ ...ok('ia1', 'Fresh Depot'), lastDataAt: iso(NOW - QUIET_AFTER_MS + 60000) }],
      },
      wheelseye: { accounts: [] },
    });
    expect(accounts[0].state).toBe('ok');
    expect(summary.kind).toBe('good');
  });

  it('applies the same rule to FleetEdge checks', () => {
    const { accounts } = build({
      fleetEdge: {
        accounts: [
          {
            accountId: 'fe1',
            friendlyName: 'Northern Depot',
            vehicleCount: 64,
            lastPullAt: iso(NOW - 3 * DAY),
          },
        ],
        pull: {},
      },
      ialert: { accounts: [] },
      wheelseye: { accounts: [] },
    });
    expect(accounts[0].state).toBe('quiet');
  });

  it('sorts broken, then quiet, then waiting, then ok', () => {
    const { accounts } = build({
      fleetEdge: { accounts: [], pull: {} },
      ialert: {
        accounts: [
          ok('ia-ok', 'Sending'),
          { ...ok('ia-quiet', 'Quiet'), lastDataAt: iso(NOW - 4 * DAY) },
          { ...ok('ia-waiting', 'Waiting'), lastDataAt: null },
        ],
      },
      wheelseye: {
        accounts: [{ ...ok('we-broken', 'Broken'), status: 'NEEDS_REAUTH' }],
      },
    });
    expect(accounts.map((a) => a.state)).toEqual(['broken', 'quiet', 'waiting', 'ok']);
  });
});

describe('disabled accounts', () => {
  const disabled = {
    accountId: 'ia-off',
    friendlyName: 'Closed Depot',
    status: 'ACTIVE',
    accountStatus: 'DISABLED',
    vehicleCount: 3,
  };

  it('sorts disabled rows after the broken rows the user can fix', () => {
    const { accounts } = build({
      fleetEdge: { accounts: [], pull: {} },
      ialert: { accounts: [disabled] },
      wheelseye: {
        accounts: [{ ...ok('we-broken', 'Broken'), status: 'NEEDS_REAUTH' }],
      },
    });
    expect(accounts.map((a) => a.name)).toEqual(['Broken', 'Closed Depot']);
    expect(accounts[1].state).toBe('broken');
    expect(accounts[1].disabled).toBe(true);
    expect(accounts[1].reason).toBe('Disabled by admin');
  });
});

describe('FleetEdge status failures', () => {
  it('shows the cached accounts and the error, without hiding the other portals', () => {
    const { accounts, summary } = build({
      fleetEdge: {
        accounts: [{ accountId: 'fe1', friendlyName: 'Northern Depot', vehicleCount: 64 }],
        pull: {},
        error: 'Could not check FleetEdge. Showing the last known status.',
      },
      ialert: { accounts: [ok('ia1', 'Eastern Depot')] },
      wheelseye: { accounts: [] },
    });
    expect(summary.kind).toBe('offline');
    expect(summary.failedProviders).toEqual(['fleetedge']);
    expect(summary.problem).toBe('Could not check FleetEdge. Showing the last known status.');
    expect(accounts.map((a) => a.name)).toEqual(['Northern Depot', 'Eastern Depot']);
  });
});
