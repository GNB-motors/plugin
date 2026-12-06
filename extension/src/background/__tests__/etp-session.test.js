/**
 * eTP session tests — lane X1.2
 * ═══════════════════════════════════════════════════════
 * The heartbeat tells the server whether this PC can act on an eTP job at
 * all, and which adapter version answered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const BACKEND = 'https://api.test';

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('etp session', () => {
  let store;
  let fetchMock;
  let session;

  const makeChrome = () => ({
    storage: {
      local: {
        get: vi.fn((keys) => {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
            if (k in store) out[k] = store[k];
          });
          return Promise.resolve(out);
        }),
        set: vi.fn((data) => {
          Object.assign(store, data);
          return Promise.resolve();
        }),
      },
    },
    tabs: { query: vi.fn(() => Promise.resolve([])) },
  });

  beforeEach(async () => {
    vi.resetModules();
    store = { authToken: 'test-jwt' };
    fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ data: { ok: true } })));
    vi.stubGlobal('chrome', makeChrome());
    vi.stubGlobal('fetch', fetchMock);
    vi.doMock('../config.js', () => ({
      config: {
        BACKEND_BASE_URL: BACKEND,
        API_PREFIX: '/api/extension',
        FETCH_TIMEOUT_MS: 5_000,
      },
    }));
    session = await import('../etp/session.js');
  });

  it('gives this browser a stable install id', async () => {
    const first = await session.getInstallId();
    const second = await session.getInstallId();

    expect(first).toBeTruthy();
    expect(second).toBe(first);
    expect(store.etpInstallId).toBe(first);
  });

  it('reports the sign-in state with the adapter version', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { ok: true, pollSeconds: 60 } }));

    const res = await session.heartbeat({
      adapter: { isLoggedIn: vi.fn(() => Promise.resolve(true)) },
      tabProvider: vi.fn(() => Promise.resolve({ id: 5 })),
    });

    expect(res.state).toBe('LOGGED_IN');
    expect(res.pollSeconds).toBe(60);

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BACKEND}/api/extension/etp/session`);
    const body = JSON.parse(opts.body);
    expect(body.state).toBe('LOGGED_IN');
    expect(body.portal).toBe('ekhanij-mp');
    expect(body.adapterVersion).toBe('ekhanij-mp-1');
    expect(body.installId).toBeTruthy();

    expect(store.etpSession.state).toBe('LOGGED_IN');
    expect(store.etpSession.pollSeconds).toBe(60);
  });

  it('says LOGGED_OUT when no eKhanij tab is open', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { ok: true } }));

    const res = await session.heartbeat({ tabProvider: vi.fn(() => Promise.resolve(null)) });

    expect(res.state).toBe('LOGGED_OUT');
  });

  it('says LOGGED_OUT when the portal page cannot be read', async () => {
    const res = await session.detectLoginState({
      adapter: { isLoggedIn: vi.fn(() => Promise.reject(new Error('no helper'))) },
      tabProvider: vi.fn(() => Promise.resolve({ id: 5 })),
    });

    expect(res).toBe('LOGGED_OUT');
  });
});
