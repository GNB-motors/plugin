import { describe, it, expect } from 'vitest';
import { buildAccountsModel, rowMeta } from '../accountsModel.js';

const NOW = new Date('2026-12-27T10:00:00Z').getTime();
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();

const fe = {
  accounts: [
    { accountId: 'fe1', friendlyName: 'Northern Depot', vehicleCount: 64, lastPullAt: minsAgo(4) },
    { accountId: 'fe2', friendlyName: 'Western Yard', vehicleCount: 138, lastPullAt: minsAgo(4) },
  ],
  pull: { nextRunAt: new Date(NOW + 26 * 60000).toISOString() },
};

const ialert = {
  accounts: [
    {
      accountId: 'al1',
      friendlyName: 'Eastern Depot',
      status: 'ACTIVE',
      vehicleCount: 48,
      lastDataAt: minsAgo(9),
    },
  ],
};

const wheelseye = {
  accounts: [
    {
      accountId: 'we1',
      friendlyName: 'City Fleet',
      status: 'NEEDS_REAUTH',
      vehicleCount: 14,
      lastDataAt: minsAgo(4000),
    },
  ],
};

const build = (input) => buildAccountsModel({ now: NOW, ...input });

describe('accountsModel summary kinds', () => {
  it('is loading while a provider has not answered', () => {
    const { summary } = build({ fleetEdge: fe, ialert: undefined, wheelseye: undefined });
    expect(summary.kind).toBe('loading');
    expect(summary.headline).not.toMatch(/Everything is sending data/);
  });

  it('is offline after a failed status call, and still lists the other providers', () => {
    const { summary, accounts } = build({
      fleetEdge: fe,
      ialert: { accounts: [], error: 'boom', errorStatus: 500 },
      wheelseye: { accounts: [] },
    });
    expect(summary.kind).toBe('offline');
    expect(summary.failedProviders).toEqual(['ialert']);
    expect(accounts.map((a) => a.id)).toEqual(['fe1', 'fe2']);
  });

  it('is empty with zero accounts', () => {
    const { summary } = build({
      fleetEdge: { accounts: [] },
      ialert: { accounts: [] },
      wheelseye: { accounts: [] },
    });
    expect(summary.kind).toBe('empty');
  });

  it('is good only when every account is ok', () => {
    const { summary } = build({
      fleetEdge: fe,
      ialert,
      wheelseye: { accounts: [] },
    });
    expect(summary.kind).toBe('good');
    expect(summary.headline).toBe('Everything is sending data');
    expect(summary.lines[0]).toBe('250 trucks from 3 accounts');
    // FleetEdge sends lastPullAt, which is a check and not data.
    expect(summary.lines[1]).toMatch(/^Newest check /);
    expect(summary.newestKind).toBe('checked');
  });

  it('is needsYou when an account is broken, and says how many trucks stopped', () => {
    const { summary } = build({ fleetEdge: fe, ialert, wheelseye });
    expect(summary.kind).toBe('needsYou');
    expect(summary.headline).toBe('1 account needs you');
    expect(summary.lines[0]).toBe('14 trucks stopped on 24 Dec.');
  });

  it('never says all good while a provider is still loading or failed', () => {
    const loading = build({ fleetEdge: fe, ialert, wheelseye: undefined });
    const failed = build({
      fleetEdge: fe,
      ialert,
      wheelseye: { accounts: [], error: 'offline', errorStatus: 0 },
    });
    expect(loading.summary.kind).not.toBe('good');
    expect(failed.summary.kind).not.toBe('good');
  });

  it('waits instead of claiming data when an account has none yet', () => {
    const { summary } = build({
      fleetEdge: { accounts: [] },
      ialert: {
        accounts: [{ accountId: 'al9', friendlyName: 'New', status: 'ACTIVE', vehicleCount: 3 }],
      },
      wheelseye: { accounts: [] },
    });
    expect(summary.kind).toBe('needsYou');
    expect(summary.headline).toBe('Waiting for first data');
  });
});

describe('accountsModel rows', () => {
  it('puts broken accounts first and keeps the rest in provider order', () => {
    const { accounts } = build({ fleetEdge: fe, ialert, wheelseye });
    expect(accounts.map((a) => a.id)).toEqual(['we1', 'fe1', 'fe2', 'al1']);
  });

  it('keeps values the backend did not send unknown', () => {
    const { accounts } = build({
      fleetEdge: { accounts: [{ accountId: 'fe9', friendlyName: 'Quiet' }], pull: {} },
      ialert: { accounts: [] },
      wheelseye: { accounts: [] },
    });
    const row = accounts[0];
    expect(row.trucks).toBeNull();
    expect(row.lastDataAt).toBeNull();
    expect(row.state).toBe('waiting');
    expect(rowMeta(row, NOW)).toBe('waiting for first data');
    expect(row.details.nextCheckAt).toBeNull();
  });

  it('gives next check and sign-in days to FleetEdge only', () => {
    const { accounts } = build({
      fleetEdge: {
        accounts: [
          {
            accountId: 'fe1',
            friendlyName: 'Northern Depot',
            vehicleCount: 64,
            lastPullAt: minsAgo(4),
            refreshExpiresAt: new Date(NOW + 40 * 86400000).toISOString(),
          },
        ],
        pull: { nextRunAt: new Date(NOW + 26 * 60000).toISOString() },
      },
      ialert,
      wheelseye: { accounts: [] },
    });
    const [feRow, alRow] = accounts;
    expect(feRow.details.nextCheckAt).toBeTruthy();
    expect(feRow.details.signInByAt).toBeTruthy();
    expect(alRow.details.nextCheckAt).toBeNull();
    expect(alRow.details.signInByAt).toBeNull();
  });

  it('uses the drop reason the backend sent', () => {
    const { accounts } = build({
      fleetEdge: { accounts: [] },
      ialert: { accounts: [] },
      wheelseye: {
        accounts: [
          {
            accountId: 'we2',
            friendlyName: 'City Fleet',
            status: 'NEEDS_REAUTH',
            vehicleCount: 14,
            lastErrorMessage: 'Token refused',
          },
        ],
      },
    });
    expect(accounts[0].state).toBe('broken');
    expect(accounts[0].reason).toBe('Token refused');
    expect(rowMeta(accounts[0], NOW)).toBe('Token refused · 14 trucks');
  });

  it('falls back to a plain signed-out reason', () => {
    const { accounts } = build({ fleetEdge: { accounts: [] }, ialert: { accounts: [] }, wheelseye });
    expect(accounts[0].reason).toBe('Signed out of WheelsEye');
  });
});
