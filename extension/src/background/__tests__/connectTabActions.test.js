import { describe, it, expect, beforeEach, vi } from 'vitest';

const SESSION = {};
const LOCAL = {};
let onMessage;
let mod;

const spies = {
  completeFleetEdgeLink: vi.fn(async () => ({ sessionCleared: true })),
  clearConnectPending: vi.fn(async () => {}),
  trackIalertTab: vi.fn(async () => {}),
  trackWheelseyeTab: vi.fn(async () => {}),
};

async function load() {
  vi.resetModules();
  for (const k of Object.keys(spies)) spies[k].mockClear();

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (keys) => {
          const out = {};
          for (const k of [].concat(keys)) if (k in LOCAL) out[k] = LOCAL[k];
          return out;
        }),
        set: vi.fn(async (obj) => Object.assign(LOCAL, obj)),
        remove: vi.fn(async (keys) => {
          for (const k of [].concat(keys)) delete LOCAL[k];
        }),
      },
      session: {
        get: vi.fn(async (key) => ({ [key]: SESSION[key] })),
        set: vi.fn(async (obj) => Object.assign(SESSION, obj)),
        remove: vi.fn(async (key) => delete SESSION[key]),
      },
    },
    alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    runtime: {
      id: 'ext-id',
      onMessage: { addListener: (fn) => (onMessage = fn) },
      onMessageExternal: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      getManifest: vi.fn(() => ({ version: '2.0.0' })),
    },
    tabs: {
      create: vi.fn(async ({ url }) => ({ id: 7, url })),
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => ({})),
      remove: vi.fn(async () => {}),
      onRemoved: { addListener: vi.fn() },
    },
    browsingData: { remove: vi.fn(async () => {}) },
    notifications: { create: vi.fn(), clear: vi.fn(), onButtonClicked: { addListener: vi.fn() }, onClicked: { addListener: vi.fn() } },
  });

  vi.doMock('../fleetedgeLink.js', () => ({
    connectFleetEdge: vi.fn(),
    getFleetEdgeStatus: vi.fn(async () => ({ accounts: [], pull: {} })),
    disconnectFleetEdge: vi.fn(),
    disconnectFleetEdgeAccount: vi.fn(),
    reconnectFleetEdgeAccount: vi.fn(),
    renameFleetEdgeAccount: vi.fn(),
    resetNotifiedAccounts: vi.fn(),
    pushRotatedRefreshToken: vi.fn(),
    completeFleetEdgeLink: spies.completeFleetEdgeLink,
  }));
  vi.doMock('../ialertLink.js', () => ({
    connectIalert: vi.fn(),
    trackIalertTab: spies.trackIalertTab,
    untrackIalertTab: vi.fn(),
    linkIalertSession: vi.fn(),
    forwardIalertRotation: vi.fn(),
    refreshIalertStatus: vi.fn(async () => ({ success: true, accounts: [] })),
    unlinkIalert: vi.fn(),
  }));
  vi.doMock('../wheelseyeLink.js', () => ({
    connectWheelseye: vi.fn(),
    trackWheelseyeTab: spies.trackWheelseyeTab,
    untrackWheelseyeTab: vi.fn(),
    refreshWheelseyeStatus: vi.fn(async () => ({ success: true, accounts: [] })),
    unlinkWheelseye: vi.fn(),
    clearConnectPending: spies.clearConnectPending,
    handleWheelseyeSessionCaptured: vi.fn(),
  }));
  vi.doMock('../backendApi.js', () => ({
    login: vi.fn(),
    logout: vi.fn(),
    isAuthenticated: vi.fn(async () => false),
    backendFetch: vi.fn(),
    fetchStatus: vi.fn(),
  }));
  vi.doMock('../telemetry.js', () => ({
    startTelemetry: vi.fn(),
    record: vi.fn(),
    LAYERS: { MESSAGE: 'm', IALERT: 'i', WHEELSEYE: 'w', TASK: 't' },
    createLayerLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
    getEvents: vi.fn(),
    clearEvents: vi.fn(),
    getStats: vi.fn(),
    getHealthSnapshot: vi.fn(),
    getBreadcrumbs: vi.fn(),
  }));

  mod = await import('../index.js');
  mod = await import('../../shared/connectTabs.js');
}

const wheelseyeSender = (tabId) => ({
  id: 'ext-id',
  url: 'https://wheelseye.com/login',
  tab: { id: tabId },
});
const ialertSender = (tabId) => ({
  id: 'ext-id',
  url: 'https://ialert.ashokleyland.com/login',
  tab: { id: tabId },
});

function send(message, sender) {
  return new Promise((resolve) => {
    const kept = onMessage(message, sender, resolve);
    if (kept !== true) resolve(undefined);
  });
}

describe('CONNECT_TAB_ACTION', () => {
  beforeEach(async () => {
    for (const k of Object.keys(SESSION)) delete SESSION[k];
    for (const k of Object.keys(LOCAL)) delete LOCAL[k];
    await load();
  });

  it('closes a tab we opened and never clears portal data', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    const res = await send({ type: 'CONNECT_TAB_ACTION', action: 'close' }, wheelseyeSender(tabId));
    expect(res).toMatchObject({ success: true, closed: true });
    expect(chrome.tabs.remove).toHaveBeenCalledWith(tabId);
    expect(chrome.browsingData.remove).not.toHaveBeenCalled();
  });

  it("never closes a tab the user opened", async () => {
    const res = await send({ type: 'CONNECT_TAB_ACTION', action: 'close' }, wheelseyeSender(42));
    expect(res.success).toBe(false);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    expect(chrome.browsingData.remove).not.toHaveBeenCalled();
  });

  it('ignores an action from a tab of another provider', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    const res = await send({ type: 'CONNECT_TAB_ACTION', action: 'close' }, ialertSender(tabId));
    expect(res.success).toBe(false);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('keep leaves the tab open and forgets it', async () => {
    const { tabId } = await mod.openConnectTab('ialert', 'https://ialert.ashokleyland.com/');
    const res = await send({ type: 'CONNECT_TAB_ACTION', action: 'keep' }, ialertSender(tabId));
    expect(res).toMatchObject({ success: true, kept: true });
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    const again = await send({ type: 'CONNECT_TAB_ACTION', action: 'close' }, ialertSender(tabId));
    expect(again.success).toBe(false);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('cancel drops the pending consent and closes the tab', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    await send({ type: 'CONNECT_TAB_ACTION', action: 'cancel' }, wheelseyeSender(tabId));
    expect(spies.clearConnectPending).toHaveBeenCalled();
    expect(chrome.tabs.remove).toHaveBeenCalledWith(tabId);
    expect(chrome.browsingData.remove).not.toHaveBeenCalled();
  });

  it('FleetEdge Cancel before a link only closes that tab', async () => {
    const { tabId } = await mod.openConnectTab('fleetedge', 'https://fleetedge.home.tatamotors/');
    const res = await send(
      { type: 'CONNECT_TAB_ACTION', action: 'cancel' },
      { id: 'ext-id', url: 'https://fleetedge.home.tatamotors/dashboard', tab: { id: tabId } }
    );
    expect(res).toMatchObject({ success: true, closed: true });
    expect(chrome.tabs.remove).toHaveBeenCalledWith(tabId);
    expect(spies.completeFleetEdgeLink).not.toHaveBeenCalled();
    expect(chrome.browsingData.remove).not.toHaveBeenCalled();
  });

  it('FleetEdge after a link always clears and closes, whichever button', async () => {
    const { tabId } = await mod.openConnectTab('fleetedge', 'https://fleetedge.home.tatamotors/');
    await mod.markConnectTabLinked(tabId, { portal: 'FleetEdge' });
    await send(
      { type: 'CONNECT_TAB_ACTION', action: 'keep' },
      { id: 'ext-id', url: 'https://fleetedge.home.tatamotors/dashboard', tab: { id: tabId } }
    );
    expect(spies.completeFleetEdgeLink).toHaveBeenCalled();
  });

  it('sends the guide card only to a tab we opened', async () => {
    await send({ type: 'WHEELSEYE_TAB_READY' }, wheelseyeSender(42));
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();

    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    await send({ type: 'WHEELSEYE_TAB_READY' }, wheelseyeSender(tabId));
    const [sentTabId, message] = chrome.tabs.sendMessage.mock.calls.at(-1);
    expect(sentTabId).toBe(tabId);
    expect(message.type).toBe('GNB_CARD');
    expect(message.card.title).toBe('Sign in to WheelsEye');
  });
});

describe('cards after the portal navigates', () => {
  beforeEach(async () => {
    for (const k of Object.keys(SESSION)) delete SESSION[k];
    for (const k of Object.keys(LOCAL)) delete LOCAL[k];
    await load();
  });

  it('shows the done card again, never the guide, on a linked tab', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    await mod.markConnectTabLinked(tabId, { portal: 'WheelsEye', truckCount: 14 });
    await send({ type: 'WHEELSEYE_TAB_READY' }, wheelseyeSender(tabId));
    const [, message] = chrome.tabs.sendMessage.mock.calls.at(-1);
    expect(message.card.title).toBe('WheelsEye is connected');
    expect(message.card.body).toContain('14 trucks');
    expect(message.card.buttons.map((b) => b.label)).toEqual(['Back to GNB', 'Keep open']);
  });

  it('gives FleetEdge tabs we opened a guide card with its own last step', async () => {
    const { tabId } = await mod.openConnectTab('fleetedge', 'https://fleetedge.home.tatamotors/');
    await send(
      { type: 'FLEETEDGE_TAB_READY' },
      { id: 'ext-id', url: 'https://fleetedge.home.tatamotors/login', tab: { id: tabId } }
    );
    const [, message] = chrome.tabs.sendMessage.mock.calls.at(-1);
    expect(message.card.title).toBe('Sign in to FleetEdge');
    expect(message.card.steps[2].text).toBe('Open GNB Edge and press Connect');
    expect(message.card.warning).toBeUndefined();
  });

  it("gives a FleetEdge tab the user opened nothing", async () => {
    await send(
      { type: 'FLEETEDGE_TAB_READY' },
      { id: 'ext-id', url: 'https://fleetedge.home.tatamotors/login', tab: { id: 77 } }
    );
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });
});
