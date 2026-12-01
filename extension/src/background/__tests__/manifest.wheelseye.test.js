/**
 * WheelsEye capture scripts are declared statically in the manifest (same
 * pattern as iALERT: no runtime registration, no "scripting" permission).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(
  readFileSync(new URL('../../../manifest.json', import.meta.url), 'utf-8')
);
const WHEELSEYE = 'https://wheelseye.com/*';

describe('manifest — WheelsEye', () => {
  it('declares the MAIN-world spy and the ISOLATED reader, both at document_start', () => {
    const scripts = manifest.content_scripts.filter((c) => c.matches.includes(WHEELSEYE));
    expect(scripts).toEqual([
      {
        matches: [WHEELSEYE],
        js: ['src/content/wheelseyeSessionSpy.js'],
        run_at: 'document_start',
        world: 'MAIN',
      },
      {
        matches: [WHEELSEYE],
        js: ['src/content/wheelseyeSessionReader.js'],
        run_at: 'document_start',
        world: 'ISOLATED',
      },
    ]);
  });

  it('adds no new permission and does not make WheelsEye a host permission', () => {
    expect(manifest.permissions).not.toContain('scripting');
    expect(manifest.host_permissions).toEqual(['https://api.app.gnbedge.in/*']);
    expect(manifest.optional_host_permissions).not.toContain(WHEELSEYE);
    expect(manifest.host_permissions).not.toContain(WHEELSEYE);
  });
});
