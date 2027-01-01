import { describe, it, expect, beforeEach, vi } from 'vitest';

const LOCAL = {};
let mod;

async function load() {
  vi.resetModules();
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key) => ({ [key]: LOCAL[key] })),
        set: vi.fn(async (obj) => {
          Object.assign(LOCAL, obj);
        }),
        remove: vi.fn(async (key) => {
          delete LOCAL[key];
        }),
      },
    },
    notifications: { create: vi.fn(), clear: vi.fn() },
  });
  mod = await import('../accountDrops.js');
}

const ok = (accounts) => ({ success: true, accounts });
const dropped = { accountId: 'a1', friendlyName: 'City Fleet', status: 'NEEDS_REAUTH', vehicleCount: 14 };
const healthy = { accountId: 'a1', friendlyName: 'City Fleet', status: 'ACTIVE', vehicleCount: 14 };

describe('accountDrops', () => {
  beforeEach(async () => {
    for (const k of Object.keys(LOCAL)) delete LOCAL[k];
    await load();
  });

  it('stays quiet on the first status (baseline)', async () => {
    const res = await mod.processStatus('wheelseye', ok([dropped]));
    expect(res.notified).toEqual([]);
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  it('notifies once per drop', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    const first = await mod.processStatus('wheelseye', ok([dropped]));
    expect(first.notified).toEqual(['gnb-drop-wheelseye-a1']);
    const second = await mod.processStatus('wheelseye', ok([dropped]));
    expect(second.notified).toEqual([]);
    expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
    const opts = chrome.notifications.create.mock.calls[0][1];
    expect(opts.title).toBe('City Fleet stopped sending data');
    expect(opts.message).toBe('Signed out of WheelsEye. 14 trucks are affected.');
    expect(opts.buttons.map((b) => b.title)).toEqual(['Reconnect', 'Later']);
  });

  it('uses the backend reason when there is one', async () => {
    await mod.processStatus('ialert', ok([healthy]));
    await mod.processStatus(
      'ialert',
      ok([{ ...dropped, lastErrorMessage: 'Token rejected by iALERT' }])
    );
    expect(chrome.notifications.create.mock.calls[0][1].message).toBe(
      'Token rejected by iALERT. 14 trucks are affected.'
    );
  });

  it('re-arms after the account recovers', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    await mod.processStatus('wheelseye', ok([dropped]));
    await mod.processStatus('wheelseye', ok([healthy]));
    const again = await mod.processStatus('wheelseye', ok([dropped]));
    expect(again.notified).toEqual(['gnb-drop-wheelseye-a1']);
    expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
  });

  it('does not notify again after a service worker restart', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    await mod.processStatus('wheelseye', ok([dropped]));
    await load(); // fresh module, same chrome.storage.local
    const res = await mod.processStatus('wheelseye', ok([dropped]));
    expect(res.notified).toEqual([]);
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  it('treats an account that is gone as removed, not dropped', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    await mod.processStatus('wheelseye', ok([dropped]));
    const res = await mod.processStatus('wheelseye', ok([]));
    expect(res.notified).toEqual([]);
    expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the status call failed', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    const before = JSON.stringify(LOCAL);
    const res = await mod.processStatus('wheelseye', { success: false, error: 'offline' });
    expect(res.notified).toEqual([]);
    expect(JSON.stringify(LOCAL)).toBe(before);
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  it('forgets everything on reset', async () => {
    await mod.processStatus('wheelseye', ok([dropped]));
    await mod.resetDrops();
    expect(LOCAL.accountDrops).toBeUndefined();
  });

  it('Reconnect starts that provider connect; Later only dismisses', async () => {
    const connect = vi.fn(async () => {});
    const r1 = await mod.handleDropButton('gnb-drop-ialert-a1', 0, connect);
    expect(r1).toMatchObject({ handled: true, action: 'reconnect', provider: 'ialert' });
    expect(connect).toHaveBeenCalledWith('ialert', 'a1');
    expect(chrome.notifications.clear).toHaveBeenCalledWith('gnb-drop-ialert-a1');

    const r2 = await mod.handleDropButton('gnb-drop-ialert-a1', 1, connect);
    expect(r2).toMatchObject({ handled: true, action: 'later' });
    expect(connect).toHaveBeenCalledTimes(1);

    expect(await mod.handleDropButton('something-else', 0, connect)).toEqual({ handled: false });
  });

  it('a click on the notification body never connects', async () => {
    const connect = vi.fn();
    const res = await mod.handleDropClick('gnb-drop-wheelseye-a1');
    expect(res).toEqual({ handled: true, action: 'later' });
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('accountDrops — review fixes', () => {
  beforeEach(async () => {
    for (const k of Object.keys(LOCAL)) delete LOCAL[k];
    await load();
  });

  it('never notifies for an account an admin disabled', async () => {
    await mod.processStatus('ialert', ok([healthy]));
    const res = await mod.processStatus('ialert', ok([{ ...healthy, accountStatus: 'DISABLED' }]));
    expect(res.notified).toEqual([]);
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  it('still notifies for AUTH_FAILED', async () => {
    await mod.processStatus('ialert', ok([healthy]));
    const res = await mod.processStatus('ialert', ok([{ ...healthy, accountStatus: 'AUTH_FAILED' }]));
    expect(res.notified).toEqual(['gnb-drop-ialert-a1']);
  });

  it('accepts only a reply that says success: true', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    for (const result of [{ accounts: [dropped] }, { success: 'true', accounts: [dropped] }, null]) {
      expect((await mod.processStatus('wheelseye', result)).notified).toEqual([]);
    }
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  it('notifies once when two status calls race', async () => {
    await mod.processStatus('wheelseye', ok([healthy]));
    const [a, b] = await Promise.all([
      mod.processStatus('wheelseye', ok([dropped])),
      mod.processStatus('wheelseye', ok([dropped])),
    ]);
    expect([...a.notified, ...b.notified]).toHaveLength(1);
    expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
  });

  it('FleetEdge follows deriveAccountStatus', async () => {
    const live = {
      accountId: 'f1',
      friendlyName: 'Depot',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 7200000).toISOString(),
    };
    const lapsed = { ...live, expiresAt: new Date(Date.now() - 1000).toISOString() };
    const noExpiry = { accountId: 'f2', status: 'ACTIVE' };

    await mod.processStatus('fleetedge', ok([live, noExpiry]));
    expect((await mod.processStatus('fleetedge', ok([live, noExpiry]))).notified).toEqual([]);
    expect((await mod.processStatus('fleetedge', ok([lapsed, noExpiry]))).notified).toEqual([
      'gnb-drop-fleetedge-f1',
    ]);
    expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
  });
});
