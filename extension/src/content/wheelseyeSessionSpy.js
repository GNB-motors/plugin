/**
 * WheelsEye Session Spy (MAIN World, document_start)
 * ───────────────────────────────────────────────────
 * Executes in the MAIN world. Overrides XHR and fetch to snatch the live
 * WheelsEye session `token` request header and the account id (`oId`), sending
 * them via postMessage to the ISOLATED-world reader.
 *
 * WheelsEye is far simpler than iALERT: there is NO response encryption (plain
 * JSON everywhere) and NO refresh endpoint. Auth is a single opaque `token`
 * request header (NO "Bearer " prefix), paired with `source: OPERATOR_WEB`.
 * So this spy reads a request HEADER (FleetEdge networkSpy style) rather than
 * wrapping crypto.subtle.decrypt (iALERT style).
 *
 * Security hardening (mirrors networkSpy.js H-1/H-2):
 *   - postMessage targetOrigin is locked to window.location.origin, never '*'.
 *   - The token is emitted only AFTER the underlying request returns 2xx, and
 *     only for an allow-listed wheelseye.com API path carrying the
 *     `source: OPERATOR_WEB` header — a page script cannot forge an XHR with an
 *     attacker-chosen token and have us upload it.
 *   - Never log any intercepted value.
 */

(function () {
  if (window.__we_spy_initialized) return;
  window.__we_spy_initialized = true;

  const TARGET_ORIGIN = window.location.origin;
  // All captured WheelsEye API traffic is on the portal's own origin
  // (wheelseye.com) — no separate API host, no cookies (per the HAR capture).
  const ALLOWED_ORIGINS = [TARGET_ORIGIN, 'https://wheelseye.com'];
  // The API path prefixes seen in the capture. Anything else is rejected so a
  // page script cannot point an XHR at a path of its choosing and have us
  // upload the session token.
  const ALLOWED_PATH_PREFIXES = ['/rest/', '/argus/', '/shield/', '/app/', '/vehicle/'];
  // The login endpoint — its JSON response body carries accessToken + oId.
  const LOGIN_PATH = '/shield/admin/v3/login';
  // The required corroborating header value for a genuine portal call.
  const PORTAL_SOURCE = 'OPERATOR_WEB';

  function isAllowedUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const u = new URL(typeof rawUrl === 'string' ? rawUrl : String(rawUrl), TARGET_ORIGIN);
      if (!ALLOWED_ORIGINS.includes(u.origin)) return false;
      return ALLOWED_PATH_PREFIXES.some((p) => u.pathname.startsWith(p));
    } catch {
      return false;
    }
  }

  function isLoginUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl), TARGET_ORIGIN);
      return u.pathname.endsWith(LOGIN_PATH);
    } catch {
      return false;
    }
  }

  // The account id (oId) only appears in the login response body. Pull it from
  // any allow-listed JSON body that carries it, best-effort.
  function extractOidFromBody(text) {
    try {
      const parsed = typeof text === 'string' ? JSON.parse(text) : null;
      const data = parsed && parsed.data ? parsed.data : parsed;
      if (data && (data.oId !== undefined && data.oId !== null)) return String(data.oId);
    } catch {
      // ignore parse failures
    }
    return null;
  }

  function extractTokenFromBody(text) {
    try {
      const parsed = typeof text === 'string' ? JSON.parse(text) : null;
      const data = parsed && parsed.data ? parsed.data : null;
      if (data && typeof data.accessToken === 'string') return data.accessToken;
    } catch {
      // ignore parse failures
    }
    return null;
  }

  function emitIntercept(token, oId) {
    try {
      window.postMessage({ type: 'WHEELSEYE_INTERCEPT', token: token || null, oId: oId || null }, TARGET_ORIGIN);
    } catch {
      // postMessage failures are silent (never log raw tokens)
    }
  }

  // ─── SPY ON XHR ──────────────────────────────────────────────────────────
  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this._weUrl = url;
    this._weToken = null;
    this._weSource = null;
    return originalXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
    if (typeof header === 'string' && typeof value === 'string') {
      const h = header.toLowerCase();
      if (h === 'token') this._weToken = value;
      else if (h === 'source') this._weSource = value;
    }
    return originalXhrSetRequestHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this._weUrl;
    if (isAllowedUrl(url)) {
      const bufferedToken = this._weToken;
      const bufferedSource = this._weSource;
      const loginCall = isLoginUrl(url);
      const onLoad = () => {
        try {
          if (this.status >= 200 && this.status < 300) {
            if (loginCall) {
              // Login: the response body holds the fresh token + oId.
              const text = this.responseText;
              emitIntercept(extractTokenFromBody(text) || bufferedToken, extractOidFromBody(text));
            } else if (bufferedToken && bufferedSource === PORTAL_SOURCE) {
              // Existing session: the live `token` header is enough; oId may
              // still be unknown (null) until a login is seen.
              emitIntercept(bufferedToken, null);
            }
          }
        } catch {
          // ignore
        } finally {
          this.removeEventListener('load', onLoad);
        }
      };
      this.addEventListener('load', onLoad);
    }
    return originalXhrSend.apply(this, arguments);
  };

  // ─── SPY ON FETCH ────────────────────────────────────────────────────────
  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    let url = null;
    let token = null;
    let source = null;
    try {
      // Read the url + headers WITHOUT constructing a Request from args[0]:
      // `new Request(existingRequest)` transfers (disturbs) the original's body
      // stream, so the real fetch below would then send a body-less request and
      // the page's own POST would break. Headers never carry the body, so we
      // read them directly.
      const input = args[0];
      const init = args[1] || {};
      if (input instanceof Request) {
        url = input.url;
        const headers = init.headers ? new Headers(init.headers) : input.headers;
        token = headers.get('token');
        source = headers.get('source');
      } else {
        url = typeof input === 'string' ? input : String(input);
        const headers = new Headers(init.headers || {});
        token = headers.get('token');
        source = headers.get('source');
      }
    } catch {
      // unparseable request — fall through to the original fetch
    }

    const response = await originalFetch.apply(this, args);

    try {
      if (isAllowedUrl(url) && response && response.ok) {
        if (isLoginUrl(url)) {
          let text = null;
          try {
            text = await response.clone().text();
          } catch {
            // unreadable body — fall back to the request header token
          }
          emitIntercept(extractTokenFromBody(text) || token, extractOidFromBody(text));
        } else if (token && source === PORTAL_SOURCE) {
          emitIntercept(token, null);
        }
      }
    } catch {
      // never let interception break the page's fetch chain
    }
    return response;
  };

  // Silent init — no console output in MAIN world.
})();
