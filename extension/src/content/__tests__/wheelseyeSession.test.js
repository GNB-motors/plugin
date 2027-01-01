/**
 * WheelsEye session capture — tests the REAL content-script modules
 * (wheelseyeSessionSpy.js in the MAIN world, wheelseyeSessionReader.js in the
 * ISOLATED world) against stubbed globals.
 *
 * The spy guards are security-critical: a token is emitted ONLY for an
 * allow-listed wheelseye.com API path, ONLY after a 2xx, and (for a non-login
 * call) ONLY when the corroborating `source: OPERATOR_WEB` header is present —
 * so a page script cannot forge an upload. The reader's auto-link is the
 * consent surface: it forwards the sign-in, and the background decides whether
 * to link (a declined/`skipped` forward stays silent).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPY_SRC = fs.readFileSync(path.join(__dirname, '..', 'wheelseyeSessionSpy.js'), 'utf8');

const ORIGIN = 'https://wheelseye.com';
const LOGIN_URL = `${ORIGIN}/shield/admin/v3/login`;
const DATA_URL = `${ORIGIN}/vehicle/aggregatedMapDataForDashboard`;
const LOGIN_BODY = JSON.stringify({ data: { accessToken: 'LOGIN-TOK', oId: 778899 } });

// ─── Spy (MAIN world) ───────────────────────────────────────────────────────
describe('wheelseyeSessionSpy (real module)', () => {
  function makeFakeXhr(status, responseText) {
    return class FakeXHR {
      constructor() {
        this._listeners = {};
        this.status = 0;
        this.responseText = responseText;
      }
      open() {}
      setRequestHeader() {}
      send() {
        setTimeout(() => {
          this.status = status;
          (this._listeners.load || []).forEach((fn) => fn.call(this));
        }, 0);
      }
      addEventListener(ev, fn) {
        (this._listeners[ev] ||= []).push(fn);
      }
      removeEventListener(ev, fn) {
        this._listeners[ev] = (this._listeners[ev] || []).filter((f) => f !== fn);
      }
    };
  }

  function buildSandbox({ xhrStatus = 200, xhrResponseText = '', fetchOk = true, fetchBody = null } = {}) {
    const posted = [];
    const fakeFetch = vi.fn(async () => ({
      ok: fetchOk,
      status: fetchOk ? 200 : 500,
      clone: () => ({ text: async () => fetchBody }),
    }));
    const sandbox = { console, setTimeout, clearTimeout, URL, Request, Headers, Response, JSON };
    sandbox.window = {
      location: { origin: ORIGIN },
      postMessage: (data, targetOrigin) => posted.push({ data, targetOrigin }),
      fetch: fakeFetch,
      addEventListener: () => {},
    };
    sandbox.XMLHttpRequest = makeFakeXhr(xhrStatus, xhrResponseText);
    sandbox.fetch = fakeFetch;
    vm.createContext(sandbox);
    vm.runInContext(SPY_SRC, sandbox);
    return { sandbox, posted };
  }

  const flush = () => new Promise((r) => setTimeout(r, 5));

  it('a login XHR (2xx) posts the body token + oId', async () => {
    const { sandbox, posted } = buildSandbox({ xhrStatus: 200, xhrResponseText: LOGIN_BODY });
    const xhr = new sandbox.XMLHttpRequest();
    xhr.open('POST', LOGIN_URL);
    xhr.send();
    await flush();
    expect(posted).toHaveLength(1);
    expect(posted[0].data).toEqual({ type: 'WHEELSEYE_INTERCEPT', token: 'LOGIN-TOK', oId: '778899' });
    expect(posted[0].targetOrigin).toBe(ORIGIN);
  });

  it('an existing-session XHR posts the token header when source is OPERATOR_WEB', async () => {
    const { sandbox, posted } = buildSandbox({ xhrStatus: 200 });
    const xhr = new sandbox.XMLHttpRequest();
    xhr.open('GET', DATA_URL);
    xhr.setRequestHeader('token', 'HDR-TOK');
    xhr.setRequestHeader('source', 'OPERATOR_WEB');
    xhr.send();
    await flush();
    expect(posted).toHaveLength(1);
    expect(posted[0].data).toEqual({ type: 'WHEELSEYE_INTERCEPT', token: 'HDR-TOK', oId: null });
  });

  it('does NOT post without the OPERATOR_WEB corroborating header', async () => {
    const { sandbox, posted } = buildSandbox({ xhrStatus: 200 });
    const xhr = new sandbox.XMLHttpRequest();
    xhr.open('GET', DATA_URL);
    xhr.setRequestHeader('token', 'HDR-TOK');
    xhr.setRequestHeader('source', 'SOMETHING_ELSE');
    xhr.send();
    await flush();
    expect(posted).toHaveLength(0);
  });

  it('does NOT post on a non-2xx response', async () => {
    const { sandbox, posted } = buildSandbox({ xhrStatus: 401 });
    const xhr = new sandbox.XMLHttpRequest();
    xhr.open('GET', DATA_URL);
    xhr.setRequestHeader('token', 'HDR-TOK');
    xhr.setRequestHeader('source', 'OPERATOR_WEB');
    xhr.send();
    await flush();
    expect(posted).toHaveLength(0);
  });

  it('does NOT post for a non-allow-listed path even on 2xx', async () => {
    const { sandbox, posted } = buildSandbox({ xhrStatus: 200 });
    const xhr = new sandbox.XMLHttpRequest();
    xhr.open('GET', `${ORIGIN}/evil/steal`);
    xhr.setRequestHeader('token', 'HDR-TOK');
    xhr.setRequestHeader('source', 'OPERATOR_WEB');
    xhr.send();
    await flush();
    expect(posted).toHaveLength(0);
  });

  it('the fetch path posts a login token + oId from the response body', async () => {
    const { sandbox, posted } = buildSandbox({ fetchOk: true, fetchBody: LOGIN_BODY });
    await sandbox.window.fetch(LOGIN_URL, { method: 'POST', headers: { source: 'OPERATOR_WEB' } });
    await flush();
    expect(posted).toHaveLength(1);
    expect(posted[0].data).toEqual({ type: 'WHEELSEYE_INTERCEPT', token: 'LOGIN-TOK', oId: '778899' });
  });

  it('does NOT disturb a Request body passed to fetch (the page POST survives)', async () => {
    const { sandbox, posted } = buildSandbox({ fetchOk: true });
    const req = new Request(DATA_URL, {
      method: 'POST',
      body: JSON.stringify({ a: 1 }),
      headers: { token: 'HDR-TOK', source: 'OPERATOR_WEB' },
    });
    await sandbox.window.fetch(req);
    await flush();
    // Headers were still read (token captured) …
    expect(posted).toHaveLength(1);
    expect(posted[0].data.token).toBe('HDR-TOK');
    // … but the body was NOT consumed, so the real request still carries it.
    expect(req.bodyUsed).toBe(false);
  });
});

// ─── Reader (ISOLATED world) ─────────────────────────────────────────────────
describe('wheelseyeSessionReader (real module)', () => {
  let onWindowMessage;
  let onRuntimeMessage;
  let sent; // captured WHEELSEYE_SESSION_CAPTURED messages
  let banners;
  let cards;
  let reply; // what the background answers

  async function loadReader() {
    sent = [];
    banners = [];
    cards = [];
    reply = { success: true, accountId: 'a1' };
    const win = {
      addEventListener: (type, fn) => {
        if (type === 'message') onWindowMessage = fn;
      },
    };
    vi.stubGlobal('window', win);
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-id',
        sendMessage: async (m) => {
          if (m.type === 'WHEELSEYE_TAB_READY') return { success: true };
          sent.push(m);
          return reply;
        },
        onMessage: { addListener: (fn) => (onRuntimeMessage = fn) },
      },
    });
    vi.resetModules();
    vi.doMock('../gnbBanner.js', () => ({
      showGnbBanner: (b) => banners.push(b),
      hideGnbBanner: () => {},
      showGnbCard: (c) => cards.push(c),
    }));
    await import('../wheelseyeSessionReader.js');
    return win;
  }

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const intercept = (token, oId) => ({ type: 'WHEELSEYE_INTERCEPT', token, oId });

  beforeEach(async () => {
    await loadReader();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('auto-forwards a fresh sign-in (token + oId) and shows the linked banner', async () => {
    onWindowMessage({ source: window, origin: ORIGIN, data: intercept('T', 'o-1') });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe('WHEELSEYE_SESSION_CAPTURED');
    expect(sent[0].session).toEqual({ token: 'T', oId: 'o-1' });
    expect(banners).toHaveLength(1); // linked banner
  });

  it('stays SILENT when the background declines (skipped — no Connect pending)', async () => {
    reply = { success: false, skipped: true, reason: 'no_connect_pending' };
    onWindowMessage({ source: window, origin: ORIGIN, data: intercept('T', 'o-1') });
    await flush();
    expect(sent).toHaveLength(1); // it forwarded
    expect(banners).toHaveLength(0); // but showed nothing: consent not given
  });

  it('shows the failure banner on a real link failure', async () => {
    reply = { success: false, error: 'bad token' };
    onWindowMessage({ source: window, origin: ORIGIN, data: intercept('T', 'o-1') });
    await flush();
    expect(sent).toHaveLength(1);
    expect(banners).toHaveLength(1); // failure banner
  });

  it('does NOT forward a token-only capture (waits for the Connect button)', async () => {
    onWindowMessage({ source: window, origin: ORIGIN, data: intercept('T', null) });
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('rejects a wrong origin and a foreign source', async () => {
    onWindowMessage({ source: window, origin: 'https://evil.example', data: intercept('T', 'o-1') });
    onWindowMessage({ source: {}, origin: ORIGIN, data: intercept('T', 'o-1') });
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('answers READ_WHEELSEYE_SESSION with the cached session, only for this extension', async () => {
    onWindowMessage({ source: window, origin: ORIGIN, data: intercept('T', 'o-1') });
    await flush();
    let answer;
    onRuntimeMessage({ type: 'READ_WHEELSEYE_SESSION' }, { id: 'ext-id' }, (r) => (answer = r));
    expect(answer.session).toEqual({ token: 'T', oId: 'o-1' });

    let foreign = 'untouched';
    const ret = onRuntimeMessage({ type: 'READ_WHEELSEYE_SESSION' }, { id: 'other-ext' }, (r) => (foreign = r));
    expect(ret).toBe(false);
    expect(foreign).toBe('untouched');
  });
});
