/**
 * Manifest + autopilot wiring tests — lane X1.3
 * ═══════════════════════════════════════════════════════
 * The eKhanij host must be optional (asked for at runtime, like the
 * FleetEdge host) so the install screen stays clean, and no banned
 * permission may creep in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(
  readFileSync(new URL('../../../manifest.json', import.meta.url), 'utf-8')
);
const EKHANIJ = 'https://ekhanij.mp.gov.in/*';

describe('manifest — eKhanij (optional host)', () => {
  it('asks for the eKhanij host at runtime, not at install time', () => {
    expect(manifest.optional_host_permissions).toContain(EKHANIJ);
    expect(manifest.host_permissions).not.toContain(EKHANIJ);
    expect(manifest.host_permissions).toEqual(['https://api.app.gnbedge.in/*']);
  });

  it('adds no permission — the page is driven without "scripting"', () => {
    expect(manifest.permissions).not.toContain('scripting');
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.permissions).not.toContain('webRequest');
  });

  it('ships the version the release is cut from', () => {
    expect(manifest.version).toBe('0.0.0.8');
  });
});

describe('etp autopilot — the popup switch', () => {
  let store;
  let permissions;
  let etp;

  beforeEach(async () => {
    vi.resetModules();
    store = {};
    permissions = { contains: vi.fn(() => Promise.resolve(true)) };
    vi.stubGlobal('chrome', {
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
      permissions,
    });
    etp = await import('../etp/index.js');
  });

  it('knows which optional permission it needs', () => {
    expect(etp.ETP_HOST_PERMISSION).toBe(EKHANIJ);
  });

  it('is off until the owner turns it on', async () => {
    expect(await etp.isAutopilotEnabled()).toBe(false);

    await etp.setAutopilotEnabled(true);

    expect(await etp.isAutopilotEnabled()).toBe(true);
    expect(store.etpAutopilot.enabled).toBe(true);
  });

  it('reports what the popup shows', async () => {
    await etp.setAutopilotEnabled(true);
    const status = await etp.getAutopilotStatus();

    expect(status.enabled).toBe(true);
    expect(status.permissionGranted).toBe(true);
    expect(status.state).toBe('LOGGED_OUT');
    expect(status.adapterVersion).toBe('ekhanij-mp-1');
  });

  it('does nothing on an alarm tick while it is off', async () => {
    const res = await etp.etpTick();

    expect(res.skipped).toBe(true);
    expect(res.job).toBeUndefined();
  });
});
