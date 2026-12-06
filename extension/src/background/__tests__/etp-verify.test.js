/**
 * eTP page-text helpers and the job guard — lane X1.2
 * ═══════════════════════════════════════════════════════
 * The server parses the result table; the extension only needs enough from
 * that text to refuse a job when the page is showing something else.
 */
import { describe, it, expect } from 'vitest';
import {
  guardPageMatchesJob,
  pageHasNoResult,
  readPassNumberFromPage,
  readVehicleRegFromPage,
  samePassNumber,
} from '../etp/verify.js';

const PAGE = [
  'eTP No 2101564101 Vehicle No MP09HH1234 District Balaghat',
  'Mineral Sand Qty 30 MT Valid Upto 23:40',
].join(' ');

describe('etp verify — reading the result table', () => {
  it('reads the eTP number and the vehicle', () => {
    expect(readPassNumberFromPage(PAGE)).toBe('2101564101');
    expect(readVehicleRegFromPage(PAGE)).toBe('MP09HH1234');
  });

  it('reads the number when the label is spelled out', () => {
    expect(readPassNumberFromPage('Pass Number: 2101564101')).toBe('2101564101');
    expect(readVehicleRegFromPage('Vehicle Number MP-09-HH-1234')).toBe('MP-09-HH-1234');
  });

  it('does not read a time as a vehicle', () => {
    expect(readVehicleRegFromPage('Vehicle No Valid Upto 23:40')).toBeNull();
  });

  it('treats an eTP-prefixed number as the same pass', () => {
    expect(samePassNumber('ETP-2101564101', '2101564101')).toBe(true);
    expect(samePassNumber('2101564101', '2101564102')).toBe(false);
  });

  it('spots the "no record" wording', () => {
    expect(pageHasNoResult('No record found for the given number')).toBe(true);
    expect(pageHasNoResult(PAGE)).toBe(false);
  });
});

describe('etp verify — the guard', () => {
  const job = { passNumber: '2101564101', vehicleReg: 'MP09HH1234' };

  it('passes when the page shows the job’s pass and vehicle', () => {
    expect(guardPageMatchesJob(job, PAGE)).toEqual({ ok: true });
  });

  it('refuses when the page shows a different pass number', () => {
    const guard = guardPageMatchesJob(job, 'eTP No 2101564999 Vehicle No MP09HH1234');
    expect(guard.ok).toBe(false);
    expect(guard.reason).toBe('PAGE_PASS_NUMBER_MISMATCH');
  });

  it('refuses when the page shows a different vehicle', () => {
    const guard = guardPageMatchesJob(job, 'eTP No 2101564101 Vehicle No MP09ZZ9999');
    expect(guard.ok).toBe(false);
    expect(guard.reason).toBe('PAGE_VEHICLE_MISMATCH');
  });

  it('does not refuse on a page that shows no pass or vehicle at all', () => {
    expect(guardPageMatchesJob(job, 'Something else entirely').ok).toBe(true);
  });
});
