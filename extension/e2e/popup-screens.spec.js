import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '..', 'dist');
const SCREENS = path.resolve(HERE, '..', 'test-results', 'screens');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();
const inDays = (d) => new Date(Date.now() + d * 86400000).toISOString();

/** A signed-in FleetEdge row that is still sending. */
const feOk = (id, name, vehicleCount = 64) => ({
  accountId: id,
  friendlyName: name,
  vehicleCount,
  lastPullAt: minsAgo(4),
  expiresAt: inDays(20),
  refreshExpiresAt: inDays(20),
  status: 'ACTIVE',
});

const portalOk = (id, name, vehicleCount = 20) => ({
  accountId: id,
  friendlyName: name,
  status: 'ACTIVE',
  vehicleCount,
  lastDataAt: minsAgo(9),
});

const status = (overrides = {}) => ({
  authenticated: true,
  user: { name: 'Ajit Kumar Singh', role: 'owner' },
  backendUrl: 'https://api.app.gnbedge.in/v1',
  fleetEdge: {
    accounts: [feOk('fe1', 'Northern Depot')],
    pull: { lastRunAt: minsAgo(4), nextRunAt: new Date(Date.now() + 26 * 60000).toISOString() },
  },
  metrics: { pending: 12, inProgress: 3, completed: 480, flagged: 2, noData: 0 },
  backendStatus: { pending: 12, inProgress: 3, completed: 480, flagged: 2, noData: 0 },
  ...overrides,
});

const noMetrics = { ...status(), metrics: null, backendStatus: null };

/** Each case: a name, the three status replies, and what must be on screen. */
const CASES = [
  {
    name: 'all-good-three-portals',
    replies: {
      status: status(),
      ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
      wheelseye: { accounts: [portalOk('we1', 'City Fleet', 14)] },
    },
    expect: { text: 'Everything is sending data' },
  },
  {
    name: 'wheelseye-broken',
    replies: {
      status: status(),
      ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
      wheelseye: {
        accounts: [
          {
            accountId: 'we1',
            friendlyName: 'City Fleet',
            status: 'NEEDS_REAUTH',
            vehicleCount: 14,
            lastDataAt: minsAgo(4000),
          },
        ],
      },
    },
    expect: { text: '1 account needs you' },
  },
  {
    name: 'loading',
    replies: { status: 'pending', ialert: 'pending', wheelseye: 'pending' },
    expect: { text: 'Loading…' },
  },
  {
    name: 'fleetedge-failed',
    replies: {
      status: status({
        fleetEdge: {
          accounts: [feOk('fe1', 'Northern Depot')],
          pull: { lastRunAt: minsAgo(40), nextRunAt: null },
          error: 'Could not check FleetEdge. Showing the last known status.',
        },
      }),
      ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
      wheelseye: { accounts: [] },
    },
    expect: { text: "Can't check everything" },
  },
  {
    name: 'backend-status-failed',
    replies: {
      status: noMetrics,
      ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
      wheelseye: { accounts: [] },
    },
    expect: { text: 'Everything is sending data', absent: 'Audit tasks' },
  },
  {
    name: 'empty',
    replies: {
      status: status({ fleetEdge: { accounts: [], pull: {} } }),
      ialert: { accounts: [] },
      wheelseye: { accounts: [] },
    },
    expect: { text: 'No accounts connected yet' },
  },
  {
    name: 'twenty-long-names',
    replies: {
      status: status({
        fleetEdge: {
          accounts: Array.from({ length: 7 }, (_, i) =>
            feOk(
              `fe${i}`,
              `Northern Depot Number ${i + 1} — Nagpur Maharashtra Regional Distribution Hub`,
              100 + i
            )
          ),
          pull: { lastRunAt: minsAgo(4), nextRunAt: inDays(0) },
        },
      }),
      ialert: {
        accounts: Array.from({ length: 7 }, (_, i) =>
          portalOk(
            `ia${i}`,
            `Ashok Leyland iALERT Customer Account ${i + 1} — Vijayawada Andhra Pradesh`,
            40 + i
          )
        ),
      },
      wheelseye: {
        accounts: Array.from({ length: 6 }, (_, i) =>
          portalOk(`we${i}`, `WheelsEye Long Haul Fleet ${i + 1} — Guwahati Assam North East`, 30 + i)
        ),
      },
    },
    expect: { text: 'Everything is sending data' },
  },
  {
    name: 'quiet-account',
    replies: {
      status: status({ fleetEdge: { accounts: [], pull: {} } }),
      ialert: {
        accounts: [
          {
            accountId: 'ia1',
            friendlyName: 'Eastern Depot',
            status: 'ACTIVE',
            vehicleCount: 14,
            lastDataAt: daysAgo(5),
          },
        ],
      },
      wheelseye: { accounts: [] },
    },
    expect: { text: '1 account has gone quiet' },
  },
];

/**
 * The popup bundle only needs `chrome` to exist; the extension itself is never
 * loaded, so a stub answers the three status messages by type.
 */
function installChromeStub(replies) {
  const answer = (value) =>
    value === 'pending' ? new Promise(() => {}) : Promise.resolve(value);
  window.chrome = {
    runtime: {
      getManifest: () => ({ version: '0.0.0.0' }),
      getURL: (p) => p,
      sendMessage: (message) => {
        const type = message?.type;
        if (type === 'GET_STATUS') return answer(replies.status);
        if (type === 'IALERT_STATUS') return answer(replies.ialert);
        if (type === 'WHEELSEYE_STATUS') return answer(replies.wheelseye);
        if (type === 'LOG_SHARE_STATUS') return Promise.resolve(replies.shareStatus || { sharing: false });
        if (type === 'LOG_SHARE_START')
          return Promise.resolve({ success: true, until: Date.now() + 86_400_000 });
        if (type === 'LOG_SHARE_STOP') return Promise.resolve({ success: true });
        return Promise.resolve({ success: true });
      },
    },
    permissions: { request: () => Promise.resolve(true) },
    storage: {
      local: { get: () => Promise.resolve({}), set: () => Promise.resolve() },
      session: { get: () => Promise.resolve({}), set: () => Promise.resolve() },
    },
    tabs: { create: () => Promise.resolve({ id: 1 }) },
  };
}

let server;
let origin;

test.beforeAll(async () => {
  fs.mkdirSync(SCREENS, { recursive: true });
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(DIST, path.normalize(rel));
    if (!file.startsWith(DIST) || !fs.existsSync(file)) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function openPopup(page, replies) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  await page.setViewportSize({ width: 380, height: 640 });
  // Nothing may be caught mid-fade in a screenshot.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(installChromeStub, replies);
  await page.goto(`${origin}/index.html`);
  return errors;
}

async function expectNoHorizontalScroll(page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const testCase of CASES) {
  test(`popup screen: ${testCase.name}`, async ({ page }) => {
    const errors = await openPopup(page, testCase.replies);
    await expect(page.getByText(testCase.expect.text, { exact: false }).first()).toBeVisible();
    if (testCase.expect.absent) {
      await expect(page.getByText(testCase.expect.absent, { exact: false })).toHaveCount(0);
    }
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: path.join(SCREENS, `${testCase.name}.png`) });
    expect(errors).toEqual([]);
  });
}

test('popup screen: account screen', async ({ page }) => {
  const errors = await openPopup(page, {
    status: status(),
    ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
    wheelseye: { accounts: [] },
  });
  await page.getByRole('button', { name: /Northern Depot/ }).click();
  await expect(page.getByText('Disconnect this account')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: path.join(SCREENS, 'account-screen.png') });
  expect(errors).toEqual([]);
});

test('popup screen: help (off)', async ({ page }) => {
  const errors = await openPopup(page, {
    status: status(),
    ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
    wheelseye: { accounts: [] },
  });
  await page.getByRole('button', { name: 'Get help' }).click();
  await expect(page.getByText('No passwords, no sign-in tokens')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share with GNB for 24 hours' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: path.join(SCREENS, 'help-off.png') });
  expect(errors).toEqual([]);
});

test('popup screen: help (sharing)', async ({ page }) => {
  const errors = await openPopup(page, {
    status: status(),
    ialert: { accounts: [portalOk('ia1', 'Eastern Depot', 48)] },
    wheelseye: { accounts: [] },
    shareStatus: { sharing: true, until: Date.now() + 86_400_000, sent: 12 },
  });
  await page.getByRole('button', { name: 'Get help' }).click();
  await expect(page.getByText('Sharing until')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop sharing' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: path.join(SCREENS, 'help-sharing.png') });
  expect(errors).toEqual([]);
});

test('popup screen: connect screen', async ({ page }) => {
  const errors = await openPopup(page, {
    status: status({ fleetEdge: { accounts: [], pull: {} } }),
    ialert: { accounts: [] },
    wheelseye: { accounts: [] },
  });
  await page.getByRole('button', { name: 'Connect an account' }).click();
  await expect(page.getByText('Where do you track these trucks?')).toBeVisible();
  await expect(page.getByText('What happens next')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: path.join(SCREENS, 'connect-screen.png') });
  expect(errors).toEqual([]);
});
