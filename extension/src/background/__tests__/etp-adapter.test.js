/**
 * eKhanij MP adapter tests — lane X1.1
 * ═══════════════════════════════════════════════════════
 * The adapter is the only file that knows the portal. These tests pin the
 * two things the plan pins down (the public verify URL and the
 * `rbsearchtype` = "eTP No" radio) and the one thing that must never be
 * guessed (the extend flow).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('etp adapter — ekhanij-mp-1', () => {
  let adapter;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(() => Promise.resolve({})),
          set: vi.fn(() => Promise.resolve()),
        },
      },
      tabs: {
        query: vi.fn(() => Promise.resolve([])),
        create: vi.fn(() => Promise.resolve({ id: 7 })),
        update: vi.fn(() => Promise.resolve({})),
        sendMessage: vi.fn(() => Promise.resolve({})),
      },
    });
    adapter = await import('../etp/adapters/ekhanij-mp-1.js');
  });

  it('pins the adapter version, the portal and the public verify page', () => {
    expect(adapter.ADAPTER_VERSION).toBe('ekhanij-mp-1');
    expect(adapter.PORTAL).toBe('ekhanij-mp');
    expect(adapter.VERIFY_URL).toBe('https://ekhanij.mp.gov.in/AppPrevious/Verify_eTP.aspx');
    expect(adapter.VERIFY_SEARCH_TYPE).toBe('eTP No');
    expect(adapter.VERIFY_RADIO_NAME).toBe('rbsearchtype');
  });

  it('verifies on the public page: radio rbsearchtype = "eTP No", then reads the result table', async () => {
    const sent = [];
    const driver = {
      openVerifyTab: vi.fn(() => Promise.resolve({ id: 42, url: adapter.VERIFY_URL })),
      send: vi.fn((tabId, command) => {
        sent.push({ tabId, command });
        if (command.action === 'READ_RESULT') return Promise.resolve({ pageText: '' });
        return Promise.resolve({
          ok: true,
          pageText: 'eTP No 2101564101 Vehicle No MP09HH1234 Valid Upto 23:40',
        });
      }),
    };

    const res = await adapter.verify('2101564101', { driver });

    expect(driver.openVerifyTab).toHaveBeenCalled();
    const cmd = sent.find((c) => c.command.action === 'VERIFY');
    expect(cmd.command.url).toBe('https://ekhanij.mp.gov.in/AppPrevious/Verify_eTP.aspx');
    expect(cmd.command.radioName).toBe('rbsearchtype');
    expect(cmd.command.searchType).toBe('eTP No');
    expect(cmd.command.passNumber).toBe('2101564101');
    expect(res.pageTextAfter).toContain('2101564101');
    expect(res.pageTextBefore).toBe('');
  });

  it('opens the public verify page in a background tab', async () => {
    const created = [];
    chrome.tabs.create = vi.fn((opts) => {
      created.push(opts);
      return Promise.resolve({ id: 9 });
    });

    const driver = adapter.createChromeDriver();
    const tab = await driver.openVerifyTab();

    expect(created[0]).toEqual({ url: adapter.VERIFY_URL, active: false });
    expect(tab.id).toBe(9);
  });

  it('names the missing page helper instead of failing silently', async () => {
    chrome.tabs.sendMessage = vi.fn(() =>
      Promise.reject(new Error('Could not establish connection.'))
    );

    const driver = adapter.createChromeDriver();
    await expect(driver.send(1, { type: 'ETP_PAGE' })).rejects.toThrow(
      /ETP_PAGE_HELPER_MISSING/
    );
  });

  it('refuses to extend until the HAR maps the flow', async () => {
    await expect(
      adapter.extend({ id: 1, passNumber: '2101564101' })
    ).rejects.toThrow('EXTEND_NOT_MAPPED_UNTIL_HAR');
  });

  it('reports the sign-in state the portal page gives', async () => {
    const on = { send: vi.fn(() => Promise.resolve({ loggedIn: true })) };
    await expect(adapter.isLoggedIn({ id: 3 }, { driver: on })).resolves.toBe(true);

    const off = { send: vi.fn(() => Promise.resolve({ loggedIn: false })) };
    await expect(adapter.isLoggedIn({ id: 3 }, { driver: off })).resolves.toBe(false);

    await expect(adapter.isLoggedIn(null, { driver: on })).resolves.toBe(false);
  });
});
