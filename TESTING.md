# GNBEdge Extension — Testing Guide

## Quick Start

```bash
cd extension
npm install
npm test                  # run all tests once
npm run test:watch        # watch mode (re-runs on file save)
npm run test:coverage     # coverage report → coverage/index.html
```

Tests use **Vitest** + **jsdom**. No browser needed — everything runs in Node.

---

## Test Suites

| File | What it covers | Cases |
|------|---------------|-------|
| `utils.test.js` | Pure utility functions | ~35 |
| `logger.test.js` | Structured logger (storage persistence) | ~9 |
| `telemetry.test.js` | LEMU 7-layer telemetry system | ~45 |
| `backendApi.test.js` | Backend auth & API calls | ~20 |
| `integration.test.js` | Cross-module flows (login → status → FleetEdge) | ~12 |
| `edge-cases-v2.test.js` | v2.0.0 optimisation: cache, multi-tab, token TTL | ~45 |
| `edge-cases-utils.test.js` | JWT decode, redact, boundary math | ~50 |

All test files live at `src/background/__tests__/`.

---

## What Each Suite Tests

### `utils.test.js`
- `istToUtc` — IST→UTC conversion including leap years and year boundary
- `buildUtcWindow` — Midnight crossing, large windows, month rollover
- `normalizeRegistration` — All separator styles (dots, slashes, underscores)
- `formatUtcDatetime` — Padding edge cases, epoch zero
- `checkTokenExpiry` — Boundary conditions, string `exp` (bug fix), missing payload
- `withRetry` — Retry logic; verifies 401/403 do NOT retry; last-attempt success path

### `logger.test.js`
- Log creation at all four levels (DEBUG / INFO / WARN / ERROR)
- Persistence to `chrome.storage.local`
- `getLogs(limit)` — Retrieval and truncation
- `clearLogs()` — Full wipe

### `telemetry.test.js`
- **Event recording** — All 7 layers (UI, MESSAGE, BACKEND, FLEETEDGE, STORAGE, TOKEN, TASK)
- **Error fingerprinting** — Dynamic data normalisation; content-hash dedup
- **Breadcrumbs** — Last-50 trail; attached to ERROR events
- **Health counters** — Per-layer / per-severity counts
- **Performance tracking** — `perfStart` / `perfEnd` duration recording
- **Layer loggers** — `createLayerLogger('BACKEND')` convenience helpers
- **Backend shipping** — Batch of 25; immediate ship on FATAL; queue survives restart
- **Storage trimming** — Max 2000 events; drops oldest INFO before WARN/ERROR
- **User environment** — Browser, OS, hardware, connection info collected on startup

### `backendApi.test.js`
- `login` — Happy path; invalid credentials; network error
- `logout` — Clears auth state in storage
- `isAuthenticated` — JWT present / absent
- `backendFetch` — Bearer header injection; 15 s timeout; **401 auto-logout**
- `fetchStatus` — Parses metrics & pull schedule correctly
- `fetchVehiclesFromBackend` — Returns vehicle array

### `integration.test.js`
- Login → fetch status — Full auth lifecycle with shared storage
- FleetEdge link — `connectFleetEdge` stores account entry after token capture
- Metrics persistence — Task metrics survive across module reloads
- Logger persistence — Log entries survive across module reloads

### `edge-cases-v2.test.js`
Focus: optimisations added in v2.0.0.

- **Status dedup cache** — Second call within 10 s returns cached result; cache invalidated on connect/logout
- **Parallel fetch** — 4 concurrent `GET_STATUS` messages resolve to same cache entry (no backend hammering)
- **Multi-tab sorting** — `connectFleetEdge` picks the FleetEdge tab with the most recent `lastAccessed`
- **Token TTL validation** — Rejects tokens expiring within 10 minutes
- **URL validation** — Index message handler rejects malformed `backendUrl` values
- **Telemetry in backendApi** — TOKEN/BACKEND layer events fire correctly during auth flows

### `edge-cases-utils.test.js`
Focus: preventing regressions on subtle bugs.

- **JWT decode** — 2-part / 4-part / invalid base64 / non-JSON payload — all handled without throw
- **`redactToken`** — `null`, `undefined`, short strings, boundary lengths — no token leak in logs
- **`checkTokenExpiry` string `exp`** — Tokens where `exp` is a string (not number) parsed correctly (was a bug)
- **`normalizeRegistration`** — All separator variants produce identical output
- **`buildUtcWindow`** — Midnight crossing does not produce negative duration
- **`withRetry` auth errors** — 401 and 403 exit immediately without retrying

---

## Manual Testing Checklist

Load the unpacked extension: `chrome://extensions` → **Load unpacked** → select `extension/dist/` after running `npm run build`.

### Authentication
- [ ] Login with valid credentials — popup shows home view, badge turns green `✓`
- [ ] Login with wrong password — error toast appears, stays on login screen
- [ ] Logout — badge clears, popup returns to login view
- [ ] Token expiry (wait or manually clear `authToken` in storage) — popup asks to re-login

### FleetEdge Multi-Account
- [ ] Open a FleetEdge tab, click **Connect** — account card appears with status chip
- [ ] Connect a second FleetEdge account — second card appears, badge updates
- [ ] Rename an account — friendly name updates immediately on the card
- [ ] Reconnect an account — replaces stale token without losing other accounts
- [ ] Disconnect one account — card removed, badge updates
- [ ] Disconnect all accounts — badge clears

### Badge States
| State | Badge |
|-------|-------|
| All accounts healthy | Green `✓` |
| One or more expiring soon | Amber `!` |
| N accounts expired | Red count `N` |
| Not authenticated | No badge |

### Auto-Refresh & Polling
- [ ] Leave popup open for 30 s — status refreshes automatically (last-updated time changes)
- [ ] Close popup, wait 2 min — service worker polls backend; reopen popup to see updated data
- [ ] Trigger 4 rapid `GET_STATUS` clicks — only 1 backend request fires within the 10 s cache window

### Token Capture (CWS-Compliant Flow)
- [ ] FleetEdge tab logged out — Connect returns clear "not logged in" error
- [ ] FleetEdge tab token expiring within 10 min — extension rejects it and asks to re-login to FleetEdge
- [ ] FleetEdge tab captured via XHR intercept — `networkSpy.js` in MAIN world captures Bearer header
- [ ] Fallback via localStorage scan — `fleetedgeTokenReader.js` finds token in storage if XHR missed

### Desktop Notifications
- [ ] Account token expires while popup is closed — Chrome notification fires once per session per account
- [ ] Same account does not fire a second notification in the same session

### Logs View
- [ ] Open **Logs** tab in popup — entries visible with timestamp, level, module
- [ ] Search box filters log entries in real time
- [ ] **Clear** wipes all entries
- [ ] **Export** downloads a `.json` file with all log entries

### Telemetry
- [ ] Open DevTools → Application → Storage → `lemu_telemetry` — events present for recent actions
- [ ] WARN/ERROR events appear in `lemu_ship_queue` until shipped to backend
- [ ] `lemu_breadcrumbs` shows last 50 actions
- [ ] `lemu_health` counters increment correctly per layer

---

## Coverage

```bash
npm run test:coverage
# → open coverage/index.html
```

Target files: all `src/background/*.js` (excludes `__tests__/`).

Current coverage focus:
- `utils.js` — 100% line coverage (pure functions, fully testable)
- `backendApi.js` — All public functions covered
- `telemetry.js` — All event recording paths covered
- `fleetedgeLink.js` — Multi-account paths covered in `edge-cases-v2.test.js`
- `index.js` (service worker) — Message routing covered; alarm handlers tested via mocks

---

## Mocking Strategy

All tests mock `chrome.*` APIs via a shared stub in `src/background/__tests__/` setup:

```js
global.chrome = {
  storage: { local: { get, set, remove } },
  runtime: { sendMessage, onMessage, lastError },
  tabs: { query, reload },
  alarms: { create, clear, onAlarm },
  notifications: { create },
  permissions: { request, contains },
};
```

- `vi.doMock()` is used in `edge-cases-v2.test.js` for per-test module isolation (avoids shared state between cache tests)
- `vi.useFakeTimers()` is used for cache TTL and retry delay tests
- No real network calls — `fetch` is mocked via `vi.fn()`

---

## Adding New Tests

1. Create or edit a file in `src/background/__tests__/`
2. Follow the naming convention: `<module>.test.js` or `edge-cases-<scope>.test.js`
3. Use `vi.mock` at the top for chrome API stubs; `vi.doMock` when you need per-test isolation
4. Run `npm run test:watch` to develop iteratively

---

## Common Issues

| Symptom | Fix |
|---------|-----|
| `nodemon: not found` in Docker | Use `npm start` (runs `node app/index.js`) not `npm run dev` |
| Extension not loading after build | Check `dist/` exists — run `npm run build` first |
| `chrome is not defined` in tests | Check chrome stub is initialised in `beforeEach` |
| Cache test flaking | Use `vi.useFakeTimers()` + `vi.advanceTimersByTime()` to control 10 s TTL |
| Service worker not updating | Go to `chrome://extensions`, click the refresh icon on GNBEdge |
