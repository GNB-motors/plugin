import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const DAY = 86_400_000;

async function freshStore() {
  vi.resetModules();
  const mod = await import('../logStore.js');
  mod._internals.resetForTest();
  await mod.clear();
  return mod;
}

describe('logStore', () => {
  let store;
  beforeEach(async () => {
    store = await freshStore();
  });

  it('stores rows and reads them back in order', async () => {
    await store.add([
      { ts: Date.now() - 1, level: 'INFO', module: 'A', message: 'first' },
      { ts: Date.now(), level: 'WARN', module: 'B', message: 'second' },
    ]);
    const rows = await store.read({ afterId: 0, limit: 10 });
    expect(rows.map((r) => r.message)).toEqual(['first', 'second']);
    expect(rows[0].id).toBeLessThan(rows[1].id);
  });

  it('reads only rows after a given id', async () => {
    await store.add([
      { ts: Date.now() - 1, level: 'INFO', module: 'A', message: 'one' },
      { ts: Date.now(), level: 'INFO', module: 'A', message: 'two' },
    ]);
    const all = await store.read({ afterId: 0, limit: 10 });
    const later = await store.read({ afterId: all[0].id, limit: 10 });
    expect(later.map((r) => r.message)).toEqual(['two']);
  });

  it('returns the newest rows from latest()', async () => {
    await store.add(
      Array.from({ length: 5 }, (_, i) => ({
        ts: Date.now() + i,
        level: 'INFO',
        module: 'A',
        message: `m${i}`,
      }))
    );
    const rows = await store.latest(2);
    expect(rows.map((r) => r.message)).toEqual(['m3', 'm4']);
  });

  it('drops rows older than 14 days', async () => {
    const now = Date.now();
    await store.add([
      { ts: now - 15 * DAY, level: 'INFO', module: 'A', message: 'old' },
      { ts: now - 2 * DAY, level: 'INFO', module: 'A', message: 'recent' },
    ]);
    await store.prune({ force: true });
    const rows = await store.read({ afterId: 0, limit: 10 });
    expect(rows.map((r) => r.message)).toEqual(['recent']);
  });

  it('drops the oldest rows beyond the cap', async () => {
    const batch = Array.from({ length: 55 }, (_, i) => ({
      ts: Date.now(),
      level: 'INFO',
      module: 'A',
      message: `m${i}`,
    }));
    await store.add(batch);
    await store.prune({ force: true, maxRows: 50 });
    const rows = await store.read({ afterId: 0, limit: 100 });
    expect(rows.length).toBe(50);
    expect(rows[0].message).toBe('m5');
  });

  it('prunes at most once an hour unless forced', async () => {
    await store.add([{ ts: Date.now() - 20 * DAY, level: 'INFO', module: 'A', message: 'old' }]);
    await store.prune({ force: true });
    await store.add([{ ts: Date.now() - 20 * DAY, level: 'INFO', module: 'A', message: 'old again' }]);
    await store.prune();
    const rows = await store.read({ afterId: 0, limit: 10 });
    expect(rows.map((r) => r.message)).toEqual(['old again']);
  });

  it('clear() empties the store', async () => {
    await store.add([{ ts: Date.now(), level: 'INFO', module: 'A', message: 'x' }]);
    await store.clear();
    expect(await store.read({ afterId: 0, limit: 10 })).toEqual([]);
  });

  it('never throws when IndexedDB is missing', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const broken = await freshStore();
    await expect(broken.add([{ ts: Date.now(), level: 'INFO', module: 'A', message: 'x' }])).resolves.toBe(0);
    await expect(broken.read({ afterId: 0, limit: 5 })).resolves.toEqual([]);
    await expect(broken.latest(5)).resolves.toEqual([]);
    await expect(broken.prune({ force: true })).resolves.toBe(0);
    await expect(broken.clear()).resolves.toBe(true);
    vi.unstubAllGlobals();
  });
});
