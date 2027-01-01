import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const DAY = 86_400_000;

function makeChrome(store) {
  return {
    storage: {
      local: {
        get: vi.fn((keys) => {
          const result = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
            if (k in store) result[k] = store[k];
          });
          return Promise.resolve(result);
        }),
        set: vi.fn((obj) => {
          Object.assign(store, obj);
          return Promise.resolve();
        }),
        remove: vi.fn((keys) => {
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
          return Promise.resolve();
        }),
      },
    },
    alarms: { create: vi.fn(), clear: vi.fn() },
    runtime: { id: 'ext-id', getManifest: () => ({ version: '9.9.9' }) },
  };
}

async function setup({ authed = true } = {}) {
  vi.resetModules();
  const store = authed ? { authToken: 'tok', backendUrl: 'https://api.test' } : {};
  const chromeMock = makeChrome(store);
  vi.stubGlobal('chrome', chromeMock);
  const logStore = await import('../logStore.js');
  logStore._internals.resetForTest();
  await logStore.clear();
  const logShare = await import('../logShare.js');
  return { store, chromeMock, logStore, logShare };
}

const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({
    ts: Date.now() + i,
    level: 'INFO',
    module: 'Test',
    message: `row ${i}`,
  }));

const ok = () => ({ ok: true, status: 200 });
const status = (code) => ({ ok: false, status: code });

describe('logShare', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends nothing while sharing is off', async () => {
    const { logStore, logShare } = await setup();
    await logStore.add(rows(3));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await logShare.tick();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await logShare.status()).toEqual({ sharing: false });
  });

  it('sends stored rows while sharing, with the agreed shape', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(2));
    const fetchMock = vi.fn(() => Promise.resolve(ok()));
    vi.stubGlobal('fetch', fetchMock);

    await logShare.start();
    await vi.waitFor(() => expect(store.logShare.sent).toBe(2));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    // The stored backendUrl (api.test) must not be able to redirect the logs.
    expect(url).not.toContain('api.test');
    expect(url).toMatch(/\/api\/extension\/telemetry\/ingest$/);
    expect(opts.headers.Authorization).toBe('Bearer tok');
    const events = JSON.parse(opts.body).events;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      layer: 'TASK',
      severity: 'INFO',
      extensionVersion: '9.9.9',
      extra: { kind: 'shared_log', level: 'INFO', module: 'Test' },
    });
    expect(events[0].id).toMatch(/^log_\d+_\d+$/);
    expect(store.logShare.sent).toBe(2);
  });

  it('stops by itself when the 24 hours are over', async () => {
    const { logStore, logShare, store, chromeMock } = await setup();
    await logStore.add(rows(2));
    store.logShare = { until: Date.now() - 1, lastId: 0, sent: 0 };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await logShare.tick();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.logShare).toBeUndefined();
    expect(chromeMock.alarms.clear).toHaveBeenCalled();
  });

  it('keeps sharing after a worker restart, but only until the window ends', async () => {
    const { logShare, store, chromeMock } = await setup();
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    expect(await logShare.resume()).toBe(true);
    expect(chromeMock.alarms.create).toHaveBeenCalledWith('logShare', { periodInMinutes: 1 });

    store.logShare = { until: Date.now() - DAY, lastId: 0, sent: 0 };
    expect(await logShare.resume()).toBe(false);
    expect(store.logShare).toBeUndefined();
  });

  it('stops and sends nothing when the user is signed out', async () => {
    const { logStore, logShare, store } = await setup({ authed: false });
    await logStore.add(rows(2));
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await logShare.tick();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.logShare).toBeUndefined();
  });

  it('moves lastId only after a 2xx', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(2));
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    const fetchMock = vi.fn(() => Promise.resolve(status(500)));
    vi.stubGlobal('fetch', fetchMock);

    await logShare.tick();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.logShare.lastId).toBe(0);
    expect(store.logShare.sent).toBe(0);
  });

  it('halves the batch when the server rejects it as too big', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(4));
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    const sizes = [];
    const fetchMock = vi.fn((_url, opts) => {
      const events = JSON.parse(opts.body).events;
      sizes.push(events.length);
      return Promise.resolve(events.length > 1 ? status(413) : ok());
    });
    vi.stubGlobal('fetch', fetchMock);

    await logShare.tick();

    expect(sizes[0]).toBe(4);
    expect(sizes[sizes.length - 1]).toBe(1);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeLessThanOrEqual(sizes[i - 1]);
    expect(store.logShare.sent).toBe(4);
  });

  it('skips a single row the server will never take', async () => {
    const { logStore, logShare, store } = await setup();
    const now = Date.now();
    await logStore.add([
      { ts: now, level: 'INFO', module: 'T', message: 'good' },
      { ts: now + 1, level: 'INFO', module: 'T', message: 'bad' },
      { ts: now + 2, level: 'INFO', module: 'T', message: 'good again' },
    ]);
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    const seen = [];
    const fetchMock = vi.fn((_url, opts) => {
      const events = JSON.parse(opts.body).events;
      seen.push(...events.map((e) => e.message));
      return Promise.resolve(events.some((e) => e.message === 'bad') ? status(400) : ok());
    });
    vi.stubGlobal('fetch', fetchMock);

    await logShare.tick();

    expect(seen).toContain('good again');
    expect(store.logShare.sent).toBe(2);
  });

  it('never runs two ticks at once', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(1));
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await gate;
      return ok();
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = logShare.tick();
    await logShare.tick(); // returns at once, the first tick is still running
    release();
    await first;

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Stop while a batch is in flight stays stopped', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(250));
    let answer;
    const fetchMock = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    vi.stubGlobal('fetch', fetchMock);
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };

    const running = logShare.tick();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await logShare.stop();
    answer(ok());
    await running;

    expect(store.logShare).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Stop between two smaller retries sends nothing more', async () => {
    const { logStore, logShare, store } = await setup();
    await logStore.add(rows(100));
    store.logShare = { until: Date.now() + DAY, lastId: 0, sent: 0 };
    const fetchMock = vi.fn(async () => {
      delete store.logShare;
      return status(413);
    });
    vi.stubGlobal('fetch', fetchMock);
    await logShare.tick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('start() refuses without a signed-in user', async () => {
    const { logShare, store } = await setup({ authed: false });
    expect(await logShare.start()).toMatchObject({ success: false });
    expect(store.logShare).toBeUndefined();
  });
});
