/**
 * WheelsEye Link Tests
 * ═══════════════════════════════════════════════════════
 * Covers wheelseyeLink.js: link / status / unlink / open, tab tracking, the
 * consent-gate flag, and connectWheelseye's three branches. The consent gate
 * (connectPendingFresh / clearConnectPending) is the guard that stops a
 * WheelsEye sign-in nobody asked to connect from auto-shipping its token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('wheelseyeLink', () => {
  let store = {};
  let session = {};
  let fetchMock;

  const makeChrome = () => ({
    storage: {
      local: {
        get: vi.fn((keys) => {
          const result = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
            if (k in store) result[k] = store[k];
          });
          return Promise.resolve(result);
        }),
        set: vi.fn((data) => {
          Object.assign(store, data);
          return Promise.resolve();
        }),
        remove: vi.fn((keys) => {
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
          return Promise.resolve();
        }),
      },
    },
    tabs: {
      create: vi.fn(() => Promise.resolve({ id: 99 })),
      sendMessage: vi.fn(() => Promise.resolve(null)),
      update: vi.fn(() => Promise.resolve({})),
      get: vi.fn((id) => Promise.resolve({ id, windowId: 7 })),
    },
    windows: { update: vi.fn(() => Promise.resolve({})) },
    browsingData: { remove: vi.fn(() => Promise.resolve()) },
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    store = { authToken: 'test-jwt-token' };
    session = {};
    fetchMock = null;
    vi.stubGlobal('chrome', makeChrome());
    chrome.storage.session = {
      get: vi.fn((keys) =>
        Promise.resolve(
          Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in session).map((k) => [k, session[k]]))
        )
      ),
      set: vi.fn((data) => {
        Object.assign(session, data);
        return Promise.resolve();
      }),
      remove: vi.fn((keys) => {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete session[k]);
        return Promise.resolve();
      }),
    };
  });

  afterEach(() => {
    vi.resetModules();
  });

  async function setup() {
    vi.doMock('../logger.js', () => ({
      createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
    }));
    vi.doMock('../config.js', () => ({
      config: { BACKEND_BASE_URL: 'http://localhost:3000', API_PREFIX: '/api/extension' },
    }));
    vi.doMock('../telemetry.js', () => ({
      createLayerLogger: () => ({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        perfStart: vi.fn(),
        perfEnd: vi.fn(),
      }),
      LAYERS: { WHEELSEYE: 'WHEELSEYE' },
    }));
    if (fetchMock) vi.stubGlobal('fetch', fetchMock);
    return import('../wheelseyeLink.js');
  }

  const okJson = (data) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ data }) });
  const errJson = (status, body) =>
    Promise.resolve({ ok: false, status, headers: { get: () => null }, json: () => Promise.resolve(body) });

  // ── linkWheelseyeSession ──────────────────────────────────────────────────
  describe('linkWheelseyeSession', () => {
    it('POSTs {token, oId}, stores oId only, returns accountId', async () => {
      let captured = null;
      fetchMock = vi.fn((url, opts) => {
        if (url.includes('/wheelseye/link-token')) captured = JSON.parse(opts.body);
        return okJson({ accountId: 'acc-1' });
      });
      const mod = await setup();

      const result = await mod.linkWheelseyeSession({ token: 'secret-tok', oId: 'o-42' });

      expect(result).toEqual({ success: true, accountId: 'acc-1' });
      expect(captured).toEqual({ token: 'secret-tok', oId: 'o-42' });
      expect(store.wheelseyeMeta).toEqual({ oId: 'o-42' });
      // No token is ever persisted.
      const allValues = Object.values(store).flatMap((v) =>
        v && typeof v === 'object' ? Object.values(v) : [v]
      );
      expect(allValues).not.toContain('secret-tok');
    });

    it('rejects an incomplete session without calling the backend', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-1' }));
      const mod = await setup();

      const result = await mod.linkWheelseyeSession({ token: 'tok', oId: null });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/incomplete/i);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('surfaces the backend error message and code', async () => {
      fetchMock = vi.fn(() => errJson(400, { message: 'WheelsEye rejected the sign-in', code: 'WHEELSEYE_BAD' }));
      const mod = await setup();

      const result = await mod.linkWheelseyeSession({ token: 'tok', oId: 'o-1' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('WheelsEye rejected the sign-in');
      expect(result.code).toBe('WHEELSEYE_BAD');
    });
  });

  // ── refreshWheelseyeStatus ────────────────────────────────────────────────
  describe('refreshWheelseyeStatus', () => {
    it('caches and returns the accounts on success', async () => {
      fetchMock = vi.fn(() => okJson([{ accountId: 'a1' }, { accountId: 'a2' }]));
      const mod = await setup();

      const result = await mod.refreshWheelseyeStatus();

      expect(result.success).toBe(true);
      expect(result.accounts).toHaveLength(2);
      expect(store.wheelseyeAccounts).toHaveLength(2);
    });

    it('falls back to cached accounts and reports errorStatus on failure', async () => {
      store.wheelseyeAccounts = [{ accountId: 'cached' }];
      fetchMock = vi.fn(() => errJson(500, { message: 'down' }));
      const mod = await setup();

      const result = await mod.refreshWheelseyeStatus();

      expect(result.success).toBe(false);
      expect(result.errorStatus).toBe(500);
      expect(result.accounts).toEqual([{ accountId: 'cached' }]);
    });
  });

  // ── unlinkWheelseye ───────────────────────────────────────────────────────
  describe('unlinkWheelseye', () => {
    it('unlinks one account without clearing local meta/accounts', async () => {
      store.wheelseyeMeta = { oId: 'o-1' };
      store.wheelseyeAccounts = [{ accountId: 'acc-1' }];
      let calledUrl = null;
      let calledBody;
      fetchMock = vi.fn((url, opts) => {
        calledUrl = url;
        calledBody = opts.body;
        return okJson({});
      });
      const mod = await setup();

      const result = await mod.unlinkWheelseye('acc-1');

      expect(result.success).toBe(true);
      expect(calledUrl).toContain('/wheelseye/unlink/acc-1');
      expect(calledBody).toBeUndefined();
      // Single-account unlink leaves local state alone.
      expect(store.wheelseyeMeta).toEqual({ oId: 'o-1' });
      expect(store.wheelseyeAccounts).toEqual([{ accountId: 'acc-1' }]);
    });

    it('unlinks all and clears local meta + accounts', async () => {
      store.wheelseyeMeta = { oId: 'o-1' };
      store.wheelseyeAccounts = [{ accountId: 'acc-1' }];
      let calledBody = null;
      fetchMock = vi.fn((url, opts) => {
        calledBody = JSON.parse(opts.body);
        return okJson({});
      });
      const mod = await setup();

      const result = await mod.unlinkWheelseye();

      expect(result.success).toBe(true);
      expect(calledBody).toEqual({ all: true });
      expect(store.wheelseyeMeta).toBeNull();
      expect(store.wheelseyeAccounts).toEqual([]);
    });

    it('surfaces an unlink error', async () => {
      fetchMock = vi.fn(() => errJson(500, { message: 'boom' }));
      const mod = await setup();

      const result = await mod.unlinkWheelseye('acc-1');

      expect(result.success).toBe(false);
      expect(result.error).toBe('boom');
    });
  });

  // ── openWheelseyeForSignIn ────────────────────────────────────────────────
  describe('openWheelseyeForSignIn', () => {
    it('opens a WheelsEye tab', async () => {
      const mod = await setup();
      const result = await mod.openWheelseyeForSignIn();
      expect(result.success).toBe(true);
      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://wheelseye.com/' });
    });

    it('reports a failure to open', async () => {
      const mod = await setup();
      chrome.tabs.create.mockRejectedValueOnce(new Error('no tabs'));
      const result = await mod.openWheelseyeForSignIn();
      expect(result.success).toBe(false);
      expect(result.error).toBe('no tabs');
    });
  });

  // ── tab tracking ──────────────────────────────────────────────────────────
  describe('tab tracking', () => {
    it('tracks, de-duplicates and caps at 10; untracks', async () => {
      const mod = await setup();
      await mod.trackWheelseyeTab('not-an-int'); // ignored
      for (let i = 1; i <= 12; i += 1) await mod.trackWheelseyeTab(i);
      await mod.trackWheelseyeTab(5); // move 5 to the end, no dupe

      const ids = session.wheelseyeTabIds;
      expect(ids).toHaveLength(10);
      expect(ids.filter((x) => x === 5)).toHaveLength(1);
      expect(ids[ids.length - 1]).toBe(5);

      await mod.untrackWheelseyeTab(5);
      expect(session.wheelseyeTabIds).not.toContain(5);
    });
  });

  // ── consent gate ──────────────────────────────────────────────────────────
  describe('consent gate', () => {
    it('is not fresh until Connect arms it, and clears', async () => {
      const mod = await setup();
      expect(await mod.connectPendingFresh()).toBe(false);

      // connectWheelseye with no usable tab → fresh path: the data is cleared
      // first, the consent is armed afterwards (no tabs → opens WheelsEye).
      await mod.connectWheelseye();
      expect(await mod.connectPendingFresh()).toBe(true);

      await mod.clearConnectPending();
      expect(await mod.connectPendingFresh()).toBe(false);
    });

    it('expires after the TTL', async () => {
      const mod = await setup();
      // Stamp a Connect from 11 minutes ago.
      session.wheelseyeConnectPending = { at: Date.now() - 11 * 60 * 1000, blockedTabIds: [] };
      expect(await mod.connectPendingFresh()).toBe(false);
    });

    it('treats an old plain-number value as not pending', async () => {
      const mod = await setup();
      // The old format: a bare timestamp, no blocked-tab list.
      session.wheelseyeConnectPending = Date.now();
      expect(await mod.connectPendingFresh()).toBe(false);
      expect(await mod.connectPendingFresh(5)).toBe(false);
    });
  });

  // ── late arming + tabs that were already open ────────────────────────────
  describe('consent arming and blocked tabs', () => {
    it('fails and leaves nothing armed when the data cannot be cleared', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      chrome.browsingData.remove.mockRejectedValueOnce(new Error('no permission'));

      const result = await mod.connectWheelseye({ fresh: true });

      expect(result.success).toBe(false);
      expect(result.state).toBe('FAILED');
      // Nothing armed → a later capture is skipped.
      expect(await mod.connectPendingFresh()).toBe(false);
      const capture = await mod.handleWheelseyeSessionCaptured(99, { token: 't', oId: 'o' });
      expect(capture).toMatchObject({ success: false, skipped: true, reason: 'no_connect_pending' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fails and leaves nothing armed when the new tab cannot be opened', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      chrome.tabs.create.mockRejectedValueOnce(new Error('no tabs'));

      const result = await mod.connectWheelseye({ fresh: true });

      expect(result.success).toBe(false);
      expect(result.state).toBe('FAILED');
      expect(await mod.connectPendingFresh()).toBe(false);
      const capture = await mod.handleWheelseyeSessionCaptured(99, { token: 't', oId: 'o' });
      expect(capture).toMatchObject({ success: false, skipped: true, reason: 'no_connect_pending' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('skips a capture from a tab that was already open, then links the new tab', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-7' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5); // the old, already-open tab

      const result = await mod.connectWheelseye({ fresh: true });
      expect(result.state).toBe('WAITING');

      // The old tab signs in first: skipped, and the consent stays armed.
      const skipped = await mod.handleWheelseyeSessionCaptured(5, { token: 'old', oId: 'o-old' });
      expect(skipped).toMatchObject({ success: false, skipped: true, reason: 'no_connect_pending' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await mod.connectPendingFresh(99)).toBe(true);

      // The new tab signs in: that is the one the user asked for.
      const linked = await mod.handleWheelseyeSessionCaptured(99, { token: 'new', oId: 'o-new' });
      expect(linked).toMatchObject({ success: true, accountId: 'acc-7' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('links a blocked tab that loaded a WheelsEye page again', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-8' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      await mod.connectWheelseye({ fresh: true });

      // The tab reloaded a WheelsEye page AFTER the data was cleared → its
      // sign-in is a new one and may use the armed consent.
      await mod.trackWheelseyeTab(5);

      const linked = await mod.handleWheelseyeSessionCaptured(5, { token: 't', oId: 'o' });
      expect(linked).toMatchObject({ success: true, accountId: 'acc-8' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('a tab reload during a link never brings a used consent back', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-5' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      await mod.connectWheelseye({ fresh: true });

      // Hold the unblock between its read and its write, and clear meanwhile.
      const realGet = chrome.storage.session.get;
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      chrome.storage.session.get = vi.fn(async (keys) => {
        const value = await realGet(keys);
        if (keys.includes('wheelseyeConnectPending')) await held;
        return value;
      });
      const reload = mod.trackWheelseyeTab(5);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const cleared = mod.clearConnectPending();
      await new Promise((resolve) => setTimeout(resolve, 5));
      release();
      await Promise.all([reload, cleared]);
      chrome.storage.session.get = realGet;

      expect(await mod.connectPendingFresh(5)).toBe(false);
    });

    it('links a capture from a tab that was never seen before', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-6' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      await mod.connectWheelseye({ fresh: true });

      // A sign-in that continues in another new tab still links.
      const linked = await mod.handleWheelseyeSessionCaptured(1234, { token: 't', oId: 'o' });
      expect(linked).toMatchObject({ success: true, accountId: 'acc-6' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  // ── connectWheelseye branches ─────────────────────────────────────────────
  describe('connectWheelseye', () => {
    it('links directly when a tracked tab already holds a full session', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn((tabId, msg) => {
        if (msg.type === 'READ_WHEELSEYE_SESSION') {
          return Promise.resolve({ session: { token: 't', oId: 'o' } });
        }
        return Promise.resolve(null);
      });

      const result = await mod.connectWheelseye();

      expect(result).toMatchObject({ success: true, state: 'LINKED', accountId: 'acc-9' });
      // A complete session is linked as-is: no local data is wiped.
      expect(chrome.browsingData.remove).not.toHaveBeenCalled();
    });

    it('starts a clean sign-in when a tab holds a token but no oId (another account)', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn((tabId, msg) => {
        if (msg.type === 'READ_WHEELSEYE_SESSION') {
          return Promise.resolve({ session: { token: 't', oId: null } }); // incomplete
        }
        return Promise.resolve(null);
      });

      const result = await mod.connectWheelseye();

      // The tab signed in to ANOTHER account is never asked to sign out: the
      // local data is cleared and a NEW tab asks for the sign-in instead.
      expect(chrome.browsingData.remove).toHaveBeenCalledTimes(1);
      expect(chrome.browsingData.remove).toHaveBeenCalledWith(
        { origins: ['https://wheelseye.com'] },
        expect.objectContaining({ cookies: true, localStorage: true })
      );
      expect(fetchMock).not.toHaveBeenCalled(); // nothing linked
      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://wheelseye.com/' });
      expect(result).toMatchObject({ success: true, state: 'WAITING', tab: 'opened' });
      expect(result.fresh).toBe(false); // plain Connect keeps the plain wording
    });

    it('opens a clean WheelsEye tab when no usable tab exists, and drops a stale tab', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn(() => Promise.reject(new Error('tab gone')));

      const result = await mod.connectWheelseye();

      expect(chrome.browsingData.remove).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ success: true, state: 'WAITING', tab: 'opened' });
      expect(result.fresh).toBe(false);
      expect(chrome.tabs.create).toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled(); // nothing linked
      expect(session.wheelseyeTabIds || []).not.toContain(5); // stale tab untracked
    });
  });

  // ── connectWheelseye — fresh ("Add": link another account) ─────────────────
  // WheelsEye tokens are opaque: no refresh, no renewal. Linking a second
  // account must not use WheelsEye's "Sign out" (that kills the first
  // account's session server-side). Instead we clear WheelsEye's data in THIS
  // browser only and open a NEW tab for the other account.
  describe('connectWheelseye — fresh', () => {
    it('clears only the WheelsEye origin, links nothing from an open tab and opens a new tab', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn((tabId, msg) => {
        if (msg.type === 'READ_WHEELSEYE_SESSION') {
          return Promise.resolve({ session: { token: 'old-token', oId: 'o-old' } });
        }
        return Promise.resolve(null);
      });

      const result = await mod.connectWheelseye({ fresh: true });

      expect(chrome.browsingData.remove).toHaveBeenCalledTimes(1);
      expect(chrome.browsingData.remove).toHaveBeenCalledWith(
        { origins: ['https://wheelseye.com'] },
        {
          cookies: true,
          localStorage: true,
          indexedDB: true,
          cacheStorage: true,
          serviceWorkers: true,
        }
      );
      // The already-open tab holds the OLD account: it is never read, never linked.
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      // A NEW tab (sessionStorage of the old one would survive browsingData).
      expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://wheelseye.com/' });
      expect(result).toMatchObject({ success: true, state: 'WAITING', tab: 'opened', fresh: true });
      // The consent window is armed, so the next sign-in links itself.
      expect(await mod.connectPendingFresh()).toBe(true);
    });

    it('fails without opening or linking anything when the data cannot be cleared', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn(() =>
        Promise.resolve({ session: { token: 'old-token', oId: 'o-old' } })
      );
      chrome.browsingData.remove.mockRejectedValueOnce(new Error('no permission'));

      const result = await mod.connectWheelseye({ fresh: true });

      expect(result.success).toBe(false);
      expect(result.state).toBe('FAILED');
      expect(result.error).toMatch(/could not clear/i);
      expect(chrome.tabs.create).not.toHaveBeenCalled();
      expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      // The wipe failed → the consent is never armed.
      expect(await mod.connectPendingFresh()).toBe(false);
    });

    it('without fresh: browsing data is never touched and the open tab links as before', async () => {
      fetchMock = vi.fn(() => okJson({ accountId: 'acc-9' }));
      const mod = await setup();
      await mod.trackWheelseyeTab(5);
      chrome.tabs.sendMessage = vi.fn((tabId, msg) => {
        if (msg.type === 'READ_WHEELSEYE_SESSION') {
          return Promise.resolve({ session: { token: 't', oId: 'o' } });
        }
        return Promise.resolve(null);
      });

      const result = await mod.connectWheelseye();

      expect(chrome.browsingData.remove).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: true, state: 'LINKED', accountId: 'acc-9' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
