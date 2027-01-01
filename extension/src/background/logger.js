import * as logStore from './logStore.js';
import { redactText } from './redact.js';

const LOG_LEVELS = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

const CURRENT_LOG_LEVEL = LOG_LEVELS.DEBUG;
const FLUSH_INTERVAL_MS = 2000;
const FLUSH_THRESHOLD = 10;

// Logs used to live in chrome.storage.local. That key is dead weight now.
try {
  if (typeof chrome !== 'undefined') chrome.storage.local.remove(['logs']);
} catch {
  /* nothing to remove */
}

let buffer = [];
let flushTimer = null;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushBuffer, FLUSH_INTERVAL_MS);
}

async function flushBuffer() {
  flushTimer = null;
  if (buffer.length === 0) return;

  const batch = buffer.splice(0);
  // logStore never throws: a broken store only costs us the rows.
  await logStore.add(batch);
}

class Logger {
  constructor(module) {
    this.module = module;
  }

  _log(level, levelName, ...args) {
    if (level < CURRENT_LOG_LEVEL) return;

    const timestamp = new Date().toISOString();
    const prefix = `[${timestamp}] [${levelName}] [${this.module}]`;
    const message = redactText(
      args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')
    );

    console[levelName.toLowerCase()](prefix, message);

    buffer.push({
      ts: Date.now(),
      level: levelName,
      module: this.module,
      message,
    });

    if (buffer.length >= FLUSH_THRESHOLD) {
      flushBuffer();
    } else {
      scheduleFlush();
    }
  }

  debug(...args) {
    this._log(LOG_LEVELS.DEBUG, 'DEBUG', ...args);
  }
  info(...args) {
    this._log(LOG_LEVELS.INFO, 'INFO', ...args);
  }
  warn(...args) {
    this._log(LOG_LEVELS.WARN, 'WARN', ...args);
  }
  error(...args) {
    this._log(LOG_LEVELS.ERROR, 'ERROR', ...args);
  }
}

export function createLogger(module) {
  return new Logger(module);
}

export async function getLogs(limit = 100) {
  await flushBuffer();
  return logStore.latest(limit);
}

export async function clearLogs() {
  buffer = [];
  await logStore.clear();
}
