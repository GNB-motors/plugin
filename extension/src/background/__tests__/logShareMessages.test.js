/**
 * Who may start or stop log sharing: only our own extension pages.
 * A portal page running our content script must never be able to.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fns = (names) => Object.fromEntries(names.map((n) => [n, vi.fn(() => Promise.resolve({ success: true }))]));

async function setup() {
  vi.resetModules();
  const logShare = {
    start: vi.fn(() => Promise.resolve({ success: true, until: 1 })),
    stop: vi.fn(() => Promise.resolve({ success: true })),
    status: vi.fn(() => Promise.resolve({ sharing: false })),
    tick: vi.fn(() => Promise.resolve()),
    resume: vi.fn(() => Promise.resolve(false)),
  };

  vi.doMock('../logShare.js', () => logShare);
  vi.doMock('../logger.js', () => ({
    createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
    getLogs: vi.fn(() => Promise.resolve([])),
    clearLogs: vi.fn(() => Promise.resolve()),
  }));
  vi.doMock('../telemetry.js', () => ({
    startTelemetry: vi.fn(),
    record: vi.fn(),
    LAYERS: { UI: 'UI', MESSAGE: 'MESSAGE', BACKEND: 'BACKEND', FLEETEDGE: 'FLEETEDGE', IALERT: 'IALERT', WHEELSEYE: 'WHEELSEYE', STORAGE: 'STORAGE', TOKEN: 'TOKEN', TASK: 'TASK' },
    createLayerLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }),
    getEvents: vi.fn(() => Promise.resolve([])),
    clearEvents: vi.fn(() => Promise.resolve()),
    getStats: vi.fn(() => Promise.resolve({})),
    getHealthSnapshot: vi.fn(() => Promise.resolve({})),
    getBreadcrumbs: vi.fn(() => []),
  }));
  vi.doMock('../backendApi.js', () => ({
    login: vi.fn(),
    logout: vi.fn(() => Promise.resolve()),
    isAuthenticated: vi.fn(() => Promise.resolve(false)),
    backendFetch: vi.fn(),
    fetchStatus: vi.fn(),
  }));
  vi.doMock('../fleetedgeLink.js', () =>
    fns([
      'connectFleetEdge',
      'getFleetEdgeStatus',
      'disconnectFleetEdge',
      'disconnectFleetEdgeAccount',
      'reconnectFleetEdgeAccount',
      'renameFleetEdgeAccount',
      'resetNotifiedAccounts',
      'pushRotatedRefreshToken',
      'completeFleetEdgeLink',
    ])
  );
  vi.doMock('../ialertLink.js', () =>
    fns([
      'connectIalert',
      'trackIalertTab',
      'untrackIalertTab',
      'linkIalertSession',
      'forwardIalertRotation',
      'refreshIalertStatus',
      'unlinkIalert',
    ])
  );
  vi.doMock('../wheelseyeLink.js', () =>
    fns([
      'connectWheelseye',
      'trackWheelseyeTab',
      'untrackWheelseyeTab',
      'refreshWheelseyeStatus',
      'unlinkWheelseye',
      'clearConnectPending',
      'handleWheelseyeSessionCaptured',
    ])
  );
  vi.doMock('../accountDrops.js', () =>
    fns(['processStatus', 'resetDrops', 'handleDropButton', 'handleDropClick'])
  );
  vi.doMock('../../shared/connectTabs.js', () =>
    fns(['readConnectTab', 'forgetConnectTab', 'markConnectTabLinked'])
  );
  vi.doMock('../../shared/linkBanners.js', () => fns(['connectGuideCard', 'connectDoneCard']));

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(() => Promise.resolve({})),
        set: vi.fn(() => Promise.resolve()),
        remove: vi.fn(() => Promise.resolve()),
      },
    },
    alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: { addListener: vi.fn() } },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    runtime: {
      id: 'ext-id',
      onMessage: { addListener: vi.fn() },
      onMessageExternal: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      getManifest: vi.fn(() => ({ version: '2.0.0' })),
    },
    tabs: { query: vi.fn(() => Promise.resolve([])), sendMessage: vi.fn(), onRemoved: { addListener: vi.fn() } },
    notifications: { create: vi.fn() },
  });

  await import('../index.js');
  const handler = chrome.runtime.onMessage.addListener.mock.calls[0]?.[0];
  const send = (message, sender) =>
    new Promise((resolve) => {
      const result = handler(message, sender, resolve);
      if (result === false) resolve(undefined);
    });
  return { send, logShare };
}

describe('log sharing messages', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('a sign-in ends sharing and clears the previous user\'s log, but keeps your own', async () => {
    const { send, logShare } = await setup();
    const api = await import('../backendApi.js');
    const { clearLogs } = await import('../logger.js');
    const login = { type: 'LOGIN', emailOrMobile: 'a', password: 'b' };
    chrome.storage.local.get.mockResolvedValue({ logOwner: 'user-a' });

    api.login.mockResolvedValue({ user: { _id: 'user-a' } });
    await send(login, { id: 'ext-id' });
    expect(logShare.stop).toHaveBeenCalledTimes(1);
    expect(clearLogs).not.toHaveBeenCalled();

    api.login.mockResolvedValue({ user: { _id: 'user-b' } });
    await send(login, { id: 'ext-id' });
    expect(logShare.stop).toHaveBeenCalledTimes(2);
    expect(clearLogs).toHaveBeenCalledTimes(1);
  });

  it('starts sharing for our own popup page', async () => {
    const { send, logShare } = await setup();
    const res = await send({ type: 'LOG_SHARE_START' }, { id: 'ext-id' });
    expect(logShare.start).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ success: true });
  });

  it('refuses a portal page that runs our content script', async () => {
    const { send, logShare } = await setup();
    const portals = [
      'https://fleetedge.home.tatamotors/dashboard',
      'https://ialert.ashokleyland.com/home',
      'https://wheelseye.com/fleet',
    ];
    for (const url of portals) {
      const res = await send({ type: 'LOG_SHARE_START' }, { id: 'ext-id', tab: { id: 7 }, url });
      expect(res).toMatchObject({ success: false });
    }
    expect(logShare.start).not.toHaveBeenCalled();
  });

  it('refuses any other extension', async () => {
    const { send, logShare } = await setup();
    const res = await send({ type: 'LOG_SHARE_START' }, { id: 'someone-else' });
    expect(res).toMatchObject({ success: false });
    expect(logShare.start).not.toHaveBeenCalled();
  });

  it('guards stop and status the same way', async () => {
    const { send, logShare } = await setup();
    const sender = { id: 'ext-id', tab: { id: 3 }, url: 'https://wheelseye.com/' };
    expect(await send({ type: 'LOG_SHARE_STOP' }, sender)).toMatchObject({ success: false });
    expect(await send({ type: 'LOG_SHARE_STATUS' }, sender)).toMatchObject({ success: false });
    expect(logShare.stop).not.toHaveBeenCalled();
    expect(logShare.status).not.toHaveBeenCalled();
  });
});
