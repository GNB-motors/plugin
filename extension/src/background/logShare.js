/**
 * "Share with GNB for 24 hours". Sends the stored log to the existing telemetry
 * ingest endpoint, oldest first, and stops by itself when the time is up.
 *
 * Nothing here writes to the log store: a sender that logs its own sends would
 * feed itself forever.
 */

import { config } from './config.js';
import { getStorage, setStorage, removeStorage } from './utils.js';
import { read as readLogs } from './logStore.js';

const KEY = 'logShare';
const ALARM = 'logShare';
export const SHARE_MS = 24 * 60 * 60 * 1000;
const BATCH_ROWS = 100;
const MAX_REQUESTS = 10;

let busy = false;
let inFlight = null; // AbortController of the batch being sent

async function readState() {
  const store = await getStorage([KEY]);
  const state = store?.[KEY];
  if (!state || typeof state.until !== 'number') return null;
  return { until: state.until, lastId: state.lastId || 0, sent: state.sent || 0 };
}

function saveState(state) {
  return setStorage({ [KEY]: state });
}

/**
 * Save progress only if this same window is still on. The user can press Stop
 * (or sign out) while a batch is in flight; saving blindly would turn sharing
 * back on.
 */
async function stillOn(state) {
  const current = await readState();
  return !!current && current.until === state.until && Date.now() < state.until;
}

async function saveProgress(state) {
  if (!(await stillOn(state))) return false;
  await saveState(state);
  return true;
}

function clearAlarm() {
  try {
    chrome.alarms.clear(ALARM);
  } catch {
    /* alarm API missing in tests */
  }
}

/** Start a fresh 24-hour window. Needs a signed-in user. */
export async function start() {
  const store = await getStorage(['authToken']);
  if (!store?.authToken) return { success: false, error: 'Sign in first' };

  const state = { until: Date.now() + SHARE_MS, lastId: 0, sent: 0 };
  await saveState(state);
  chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  // Not awaited: the first batches can take a while and the button should not.
  tick();
  return { success: true, ...state };
}

export async function stop() {
  await removeStorage([KEY]);
  inFlight?.abort();
  clearAlarm();
  return { success: true };
}

export async function status() {
  const state = await readState();
  if (!state) return { sharing: false };
  if (Date.now() >= state.until) {
    await stop();
    return { sharing: false };
  }
  return { sharing: true, until: state.until, sent: state.sent };
}

/** After a worker restart the window keeps running until `until`, no longer. */
export async function resume() {
  const state = await readState();
  if (!state || Date.now() >= state.until) {
    if (state) await stop();
    return false;
  }
  chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  return true;
}

function extensionVersion() {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return 'unknown';
  }
}

function toEvent(row, version) {
  return {
    id: `log_${row.ts}_${row.id}`,
    timestamp: new Date(row.ts).toISOString(),
    layer: 'TASK',
    // Always INFO: the server keeps ERROR rows for ever and pages people.
    severity: 'INFO',
    message: row.message,
    extensionVersion: version,
    extra: { kind: 'shared_log', level: row.level, module: row.module },
  };
}

async function post(url, token, events) {
  const controller = new AbortController();
  inFlight = controller;
  const timer = setTimeout(() => controller.abort(), config.FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (inFlight === controller) inFlight = null;
  }
}

async function runTick() {
  const state = await readState();
  if (!state) {
    clearAlarm();
    return;
  }
  if (Date.now() >= state.until) {
    await stop();
    return;
  }

  const store = await getStorage(['authToken']);
  const token = store?.authToken;
  if (!token) {
    await stop();
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const baseUrl = config.BACKEND_BASE_URL;
  const url = `${baseUrl}${config.API_PREFIX}${config.TELEMETRY_BACKEND_ENDPOINT}`;
  const version = extensionVersion();

  let size = BATCH_ROWS;
  for (let requests = 0; requests < MAX_REQUESTS; requests++) {
    const rows = await readLogs({ afterId: state.lastId, limit: size });
    if (rows.length === 0) return;
    if (!(await stillOn(state))) return;

    const res = await post(url, token, rows.map((row) => toEvent(row, version)));
    if (!res) return; // offline or timed out: try again on the next tick

    if (res.ok) {
      state.lastId = rows[rows.length - 1].id;
      state.sent += rows.length;
      if (!(await saveProgress(state))) return;
      continue;
    }

    if (res.status === 400 || res.status === 413) {
      if (size > 1) {
        size = Math.max(1, Math.floor(size / 2));
        requests--;
        continue;
      }
      // One row the server will never take: skip it so the rest still goes.
      state.lastId = rows[0].id;
      if (!(await saveProgress(state))) return;
      continue;
    }

    return; // 401, 429, 5xx: stop this tick, retry on the next one
  }
}

/** One pass. Two ticks never overlap. */
export async function tick() {
  if (busy) return;
  busy = true;
  try {
    await runTick();
  } catch {
    // Sharing is best effort; the next minute tries again.
  } finally {
    busy = false;
  }
}

export const _internals = { KEY, ALARM, BATCH_ROWS, MAX_REQUESTS };
