/**
 * Unit tests for src/background/logger.js
 *
 * The logger writes to IndexedDB (logStore.js) and redacts before it writes,
 * so the old chrome.storage.local stub is only here to prove the dead key is
 * removed on start.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const removedKeys = [];
vi.stubGlobal('chrome', {
  storage: {
    local: {
      remove: vi.fn((keys) => {
        removedKeys.push(...(Array.isArray(keys) ? keys : [keys]));
        return Promise.resolve();
      }),
    },
  },
});

const { createLogger, getLogs, clearLogs } = await import('../logger.js');

describe('logger', () => {
  beforeEach(async () => {
    await clearLogs();
  });

  it('removes the old chrome.storage.local logs key on start', () => {
    expect(removedKeys).toContain('logs');
  });

  describe('createLogger', () => {
    it('returns an object with info / warn / error / debug methods', () => {
      const log = createLogger('TestModule');
      expect(typeof log.info).toBe('function');
      expect(typeof log.warn).toBe('function');
      expect(typeof log.error).toBe('function');
      expect(typeof log.debug).toBe('function');
    });

    it('does not throw when logging strings', () => {
      const log = createLogger('TestModule');
      expect(() => log.info('hello')).not.toThrow();
      expect(() => log.warn('hmm')).not.toThrow();
      expect(() => log.error('oops')).not.toThrow();
      expect(() => log.debug('detail')).not.toThrow();
    });

    it('includes the module name in logged entries', async () => {
      const log = createLogger('MyMod');
      log.info('test message');
      const entries = await getLogs(10);
      const found = entries.some((e) => e.module === 'MyMod' && e.message.includes('test message'));
      expect(found).toBe(true);
    });

    it('redacts before a row is stored', async () => {
      const log = createLogger('Secret');
      log.info('signing in as ajit@example.com');
      const entries = await getLogs(10);
      expect(entries.some((e) => e.message.includes('ajit@example.com'))).toBe(false);
    });
  });

  describe('getLogs', () => {
    it('returns an array', async () => {
      const result = await getLogs(10);
      expect(Array.isArray(result)).toBe(true);
    });

    it('respects the limit parameter', async () => {
      const log = createLogger('LimitTest');
      for (let i = 0; i < 15; i++) log.info(`entry ${i}`);
      const result = await getLogs(5);
      expect(result.length).toBeLessThanOrEqual(5);
    });
  });

  describe('clearLogs', () => {
    it('empties the log store', async () => {
      const log = createLogger('ClearTest');
      log.info('before clear');
      await clearLogs();
      const remaining = await getLogs(100);
      const beforeClear = remaining.filter((e) => e.message === 'before clear');
      expect(beforeClear).toHaveLength(0);
    });
  });
});
