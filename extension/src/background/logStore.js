/**
 * Local log store on IndexedDB: 14 days, capped, pruned at most once an hour.
 * Logging must never break the extension, so every failure here is swallowed
 * and the rows are simply dropped.
 */

const DB_NAME = 'gnb-logs';
const DB_VERSION = 1;
const STORE = 'logs';
export const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_ROWS = 20_000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

let dbPromise = null;
let lastPruneAt = 0;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }).createIndex('ts', 'ts');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  // A failed open must not be cached, otherwise one hiccup kills logging for
  // the whole session.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

/**
 * Run `work(store)` in one transaction. `work` may return a value or a
 * function that is called once the transaction has committed. Any failure
 * resolves to null so no caller ever has to handle a log-store error.
 */
function run(mode, work) {
  return openDb()
    .then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, mode);
          let result;
          try {
            result = work(tx.objectStore(STORE));
          } catch (err) {
            reject(err);
            return;
          }
          tx.oncomplete = () => resolve(typeof result === 'function' ? result() : result);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        })
    )
    .catch(() => null);
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Store a batch of rows ({ts, level, module, message}). Returns rows written. */
export async function add(batch) {
  const rows = Array.isArray(batch) ? batch : [];
  if (rows.length === 0) return 0;
  const written = await run('readwrite', (store) => {
    for (const row of rows) {
      const rest = { ...(row || {}) };
      delete rest.id;
      store.add(rest);
    }
    return rows.length;
  });
  if (written) maybePrune();
  return written || 0;
}

function maybePrune() {
  if (Date.now() - lastPruneAt < PRUNE_EVERY_MS) return;
  prune();
}

/** Drop rows older than 14 days and anything beyond `maxRows`. */
export async function prune({ force = false, maxRows = MAX_ROWS } = {}) {
  if (!force && Date.now() - lastPruneAt < PRUNE_EVERY_MS) return 0;
  lastPruneAt = Date.now();
  const cutoff = Date.now() - KEEP_MS;
  const removed = await run('readwrite', (store) => {
    let gone = 0;
    const byAge = store.index('ts').openCursor();
    byAge.onsuccess = () => {
      const cursor = byAge.result;
      if (cursor) {
        if (cursor.value.ts < cutoff) {
          cursor.delete();
          gone++;
        }
        cursor.continue();
        return;
      }
      const countRequest = store.count();
      countRequest.onsuccess = () => {
        let extra = countRequest.result - maxRows;
        if (extra <= 0) return;
        const oldest = store.openCursor();
        oldest.onsuccess = () => {
          const cursor = oldest.result;
          if (!cursor || extra <= 0) return;
          cursor.delete();
          extra--;
          gone++;
          cursor.continue();
        };
      };
    };
    return () => gone;
  });
  return removed || 0;
}

/** Oldest-first rows with an id above `afterId`, at most `limit`. */
export async function read({ afterId = 0, limit = 100 } = {}) {
  const rows = await run('readonly', (store) =>
    requestResult(store.getAll(IDBKeyRange.lowerBound(afterId, true), limit))
  );
  return Array.isArray(rows) ? rows : [];
}

/** The newest `limit` rows, oldest first. */
export async function latest(limit = 100) {
  const rows = await run('readonly', (store) => {
    const out = [];
    return new Promise((resolve, reject) => {
      const request = store.openCursor(null, 'prev');
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor && out.length < limit) {
          out.push(cursor.value);
          cursor.continue();
          return;
        }
        resolve(out.reverse());
      };
      request.onerror = () => reject(request.error);
    });
  });
  return Array.isArray(rows) ? rows : [];
}

export async function clear() {
  await run('readwrite', (store) => store.clear());
  return true;
}

export const _internals = {
  resetForTest() {
    dbPromise = null;
    lastPruneAt = 0;
  },
};
