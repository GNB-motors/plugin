import { describe, it, expect, beforeEach, vi } from 'vitest';

const SESSION = {};
let mod;

async function load() {
  vi.resetModules();
  vi.stubGlobal('chrome', {
    tabs: { create: vi.fn(async ({ url }) => ({ id: ++chrome.__id, url })) },
    storage: {
      session: {
        get: vi.fn(async (key) => ({ [key]: SESSION[key] })),
        set: vi.fn(async (obj) => {
          Object.assign(SESSION, obj);
        }),
      },
    },
  });
  chrome.__id = 0;
  mod = await import('../connectTabs.js');
}

describe('connectTabs', () => {
  beforeEach(async () => {
    for (const k of Object.keys(SESSION)) delete SESSION[k];
    await load();
  });

  it('remembers the tab it opened', async () => {
    const opened = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    expect(opened.success).toBe(true);
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://wheelseye.com/' });
    expect(await mod.isConnectTab(opened.tabId, 'wheelseye')).toBe(true);
    expect(await mod.isConnectTab(opened.tabId, 'ialert')).toBe(false);
  });

  it('treats a tab the user opened as not ours', async () => {
    await mod.openConnectTab('ialert', 'https://ialert.ashokleyland.com/');
    expect(await mod.isConnectTab(999, 'ialert')).toBe(false);
    expect(await mod.isConnectTab(undefined, 'ialert')).toBe(false);
    expect(await mod.isConnectTab('1', 'ialert')).toBe(false);
    expect(await mod.readConnectTab(999)).toBeNull();
  });

  it('forgets a tab on request', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    expect(await mod.forgetConnectTab(tabId)).toBe(true);
    expect(await mod.isConnectTab(tabId)).toBe(false);
  });

  it('keeps both tabs when two are opened at once', async () => {
    const [a, b] = await Promise.all([
      mod.openConnectTab('ialert', 'https://ialert.ashokleyland.com/'),
      mod.openConnectTab('wheelseye', 'https://wheelseye.com/'),
    ]);
    expect(await mod.isConnectTab(a.tabId, 'ialert')).toBe(true);
    expect(await mod.isConnectTab(b.tabId, 'wheelseye')).toBe(true);
  });

  it('reports a failure to open and never claims the tab', async () => {
    chrome.tabs.create.mockRejectedValueOnce(new Error('no tabs'));
    const opened = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    expect(opened.success).toBe(false);
    expect(opened.error).toBe('no tabs');
  });

  it('says not ours when session storage cannot be read', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    chrome.storage.session.get.mockRejectedValueOnce(new Error('gone'));
    expect(await mod.isConnectTab(tabId)).toBe(false);
  });

  it('keeps the link result on the tab entry', async () => {
    const { tabId } = await mod.openConnectTab('wheelseye', 'https://wheelseye.com/');
    expect((await mod.readConnectTab(tabId)).linked).toBeUndefined();
    await mod.markConnectTabLinked(tabId, { portal: 'WheelsEye', truckCount: 14 });
    const entry = await mod.readConnectTab(tabId);
    expect(entry.linked).toMatchObject({ portal: 'WheelsEye', truckCount: 14 });
    // A tab we never opened cannot be marked.
    expect(await mod.markConnectTabLinked(999, { portal: 'WheelsEye' })).toBe(false);
  });
});
