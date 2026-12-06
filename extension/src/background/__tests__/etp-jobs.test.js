/**
 * eTP jobs tests — lane X1.2
 * ═══════════════════════════════════════════════════════
 * Claim → run on the portal → report. The outcomes that matter:
 *   OK       — the portal showed us the pass (the server parses the text)
 *   REFUSED  — the page showed a different pass or vehicle, or the extend
 *              flow is not mapped yet (the owner's HAR lands on 6 Dec)
 *   FAILED   — the portal could not be read at all
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const BACKEND = 'https://api.test';

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('etp jobs', () => {
  let store;
  let fetchMock;
  let jobs;

  const makeChrome = () => ({
    storage: {
      local: {
        get: vi.fn((keys) => {
          const out = {};
          (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
            if (k in store) out[k] = store[k];
          });
          return Promise.resolve(out);
        }),
        set: vi.fn((data) => {
          Object.assign(store, data);
          return Promise.resolve();
        }),
      },
    },
    tabs: { query: vi.fn(() => Promise.resolve([])) },
  });

  const fakeAdapter = (overrides = {}) => ({
    EXTEND_NOT_MAPPED: 'EXTEND_NOT_MAPPED_UNTIL_HAR',
    verify: vi.fn(() =>
      Promise.resolve({
        passNumber: '2101564101',
        pageTextBefore: 'before',
        pageTextAfter: 'eTP No 2101564101 Vehicle No MP09HH1234',
      })
    ),
    extend: vi.fn(),
    ...overrides,
  });

  beforeEach(async () => {
    vi.resetModules();
    store = { authToken: 'test-jwt' };
    fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ data: { ok: true } })));
    vi.stubGlobal('chrome', makeChrome());
    vi.stubGlobal('fetch', fetchMock);
    vi.doMock('../config.js', () => ({
      config: {
        BACKEND_BASE_URL: BACKEND,
        API_PREFIX: '/api/extension',
        FETCH_TIMEOUT_MS: 5_000,
      },
    }));
    jobs = await import('../etp/jobs.js');
  });

  it('claims one job from the server', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: {
          job: { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
        },
      })
    );

    const job = await jobs.claimJob();

    expect(job.id).toBe('job-1');
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BACKEND}/api/extension/etp/jobs/claim`);
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body).installId).toBeTruthy();
  });

  it('refuses an extend job until the HAR maps the flow', async () => {
    const res = await jobs.runJob({ id: 'job-1', type: 'EXTEND', passNumber: '2101564101' });

    expect(res.outcome).toBe('REFUSED');
    expect(res.error).toBe('EXTEND_NOT_MAPPED_UNTIL_HAR');
  });

  it('verifies through the adapter and hands the raw text to the server', async () => {
    const adapter = fakeAdapter();
    const res = await jobs.runJob(
      { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
      { adapter }
    );

    expect(res.outcome).toBe('OK');
    expect(res.fields.pageText).toContain('2101564101');
    expect(res.pageTextBefore).toBe('before');
    expect(adapter.verify).toHaveBeenCalledTimes(1);
  });

  it('refuses when the page shows a different pass number', async () => {
    const adapter = fakeAdapter({
      verify: vi.fn(() =>
        Promise.resolve({
          passNumber: '2101564101',
          pageTextBefore: '',
          pageTextAfter: 'eTP No 2101564999 Vehicle No MP09HH1234',
        })
      ),
    });

    const res = await jobs.runJob(
      { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
      { adapter }
    );

    expect(res.outcome).toBe('REFUSED');
    expect(res.error).toBe('PAGE_PASS_NUMBER_MISMATCH');
    expect(res.fields.detail).toContain('2101564999');
  });

  it('refuses when the page shows a different vehicle', async () => {
    const adapter = fakeAdapter({
      verify: vi.fn(() =>
        Promise.resolve({
          passNumber: '2101564101',
          pageTextBefore: '',
          pageTextAfter: 'eTP No 2101564101 Vehicle No MP09ZZ9999',
        })
      ),
    });

    const res = await jobs.runJob(
      { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
      { adapter }
    );

    expect(res.outcome).toBe('REFUSED');
    expect(res.error).toBe('PAGE_VEHICLE_MISMATCH');
  });

  it('fails when the portal has no record for the number', async () => {
    const adapter = fakeAdapter({
      verify: vi.fn(() =>
        Promise.resolve({
          passNumber: '2101564101',
          pageTextBefore: '',
          pageTextAfter: 'No record found for the given number',
        })
      ),
    });

    const res = await jobs.runJob(
      { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
      { adapter }
    );

    expect(res.outcome).toBe('FAILED');
    expect(res.error).toBe('PAGE_NO_RESULT');
  });

  it('fails when the portal cannot be read', async () => {
    const adapter = fakeAdapter({
      verify: vi.fn(() => Promise.reject(new Error('ETP_PAGE_HELPER_MISSING: no receiver'))),
    });

    const res = await jobs.runJob(
      { id: 'job-1', type: 'VERIFY', passNumber: '2101564101', vehicleReg: 'MP09HH1234' },
      { adapter }
    );

    expect(res.outcome).toBe('FAILED');
    expect(res.error).toContain('ETP_PAGE_HELPER_MISSING');
  });

  it('posts the result in the shape the server expects', async () => {
    await jobs.postResult(
      'job-1',
      {
        outcome: 'OK',
        newValidUpto: null,
        fields: { passNumber: '2101564101' },
        pageTextBefore: 'before',
        pageTextAfter: 'after',
        error: null,
      },
      { installId: 'install-1' }
    );

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BACKEND}/api/extension/etp/jobs/job-1/result`);
    expect(JSON.parse(opts.body)).toEqual({
      installId: 'install-1',
      outcome: 'OK',
      newValidUpto: null,
      fields: { passNumber: '2101564101' },
      pageTextBefore: 'before',
      pageTextAfter: 'after',
      error: null,
    });
  });

  it('does nothing when the server has no job waiting', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: {} }));

    const res = await jobs.processNextJob();

    expect(res.ran).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
