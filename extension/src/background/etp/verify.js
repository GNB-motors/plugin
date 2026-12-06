/**
 * eTP verify helpers — Background Module
 * ────────────────────────────────────────
 * Pure text helpers for the public eKhanij verify page.
 *
 * The server owns the parsing of the result table (it turns the raw text
 * into pass fields). The extension only needs two things from that text:
 *
 *   1. enough to fill `fields` for the server, and
 *   2. enough to **guard** the job — if the page shows a different pass
 *      number or a different vehicle than the job asked for, the job is
 *      refused instead of being acted on.
 *
 * Nothing here throws: a page we cannot read is "no evidence", never a
 * mismatch by itself.
 */

/** Collapse whitespace so the table text reads as a single line. */
export function normaliseText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Canonical form of an id: upper-case letters and digits only. */
export function canonicalToken(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** Digits only — used to compare ids that carry different prefixes. */
export function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every value that follows one of the given labels.
 *
 * "eTP No 2101564101" → ['2101564101']; "Vehicle No MP09HH1234" → ['MP09HH1234'].
 * The label must not be followed by another letter ("Pass No" does not match
 * inside "Pass Number"), and the value is the next token that looks like an
 * id.
 *
 * @param {string} text
 * @param {string[]} labels
 * @returns {string[]}
 */
export function findLabelledValues(text, labels) {
  const haystack = normaliseText(text);
  if (!haystack) return [];

  const found = [];
  const sorted = [...labels].sort((a, b) => b.length - a.length);
  for (const label of sorted) {
    const re = new RegExp(`${escapeRegExp(label)}(?![A-Za-z0-9])`, 'gi');
    let match = re.exec(haystack);
    while (match !== null) {
      const rest = haystack.slice(match.index + match[0].length);
      const value = /^\s*[:.)–-]?\s*([A-Za-z0-9][A-Za-z0-9/-]*)/.exec(rest);
      if (value) found.push(value[1].trim());
      match = re.exec(haystack);
    }
  }
  return found;
}

/** The first value that follows one of the given labels. */
export function findLabelledValue(text, labels) {
  return findLabelledValues(text, labels)[0] ?? null;
}

export const PASS_LABELS = ['eTP Number', 'eTP No', 'Pass Number', 'Pass No'];
export const VEHICLE_LABELS = [
  'Vehicle Number',
  'Vehicle No',
  'Vehicle Reg No',
  'Vehicle Reg',
  'Reg No',
];

/**
 * The eTP number printed on the result page (null when the page does not
 * show one).
 */
export function readPassNumberFromPage(text) {
  const candidates = findLabelledValues(text, PASS_LABELS);
  return candidates.find((value) => /\d{4,}/.test(value)) ?? null;
}

/**
 * The vehicle registration printed on the result page (null when the page
 * does not show one). A registration has digits and at least one letter;
 * a stray time like "23:40" does not qualify.
 */
export function readVehicleRegFromPage(text) {
  const candidates = findLabelledValues(text, VEHICLE_LABELS).filter(
    (value) => value.length >= 6 && /\d/.test(value)
  );
  return (
    candidates.find((value) => /[A-Z]/i.test(value)) ??
    candidates[0] ??
    null
  );
}

/**
 * Same pass number? Exact match first, then digits-only (the portal may
 * print "2101564101" while the job carries "ETP-2101564101").
 */
export function samePassNumber(a, b) {
  const ca = canonicalToken(a);
  const cb = canonicalToken(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const da = digitsOnly(a);
  const db = digitsOnly(b);
  return Boolean(da && db && da === db);
}

/**
 * Same vehicle? Exact match first, then digits-only (the portal may print
 * "09HH1234" without the state prefix).
 */
export function sameVehicle(a, b) {
  const ca = canonicalToken(a);
  const cb = canonicalToken(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const da = digitsOnly(a);
  const db = digitsOnly(b);
  return Boolean(da && db && da === db);
}

/** Does the page say it has no match for the number? */
export function pageHasNoResult(text) {
  const flat = normaliseText(text).toLowerCase();
  if (!flat) return false;
  return (
    /no\s+(record|result|data|details?|entry)\s*(was\s*)?(found|available|exist)/.test(flat) ||
    /invalid\s+(e\s*t\s*p|pass)/.test(flat)
  );
}

/**
 * Guard — the page must show the job's pass number and vehicle.
 *
 * A page that shows neither is not a mismatch (we simply have no evidence);
 * a page that shows a *different* one means the portal is on something else
 * and the job must not be acted on.
 *
 * @param {{ passNumber?: string, vehicleReg?: string }} job
 * @param {string} pageText
 * @returns {{ ok: boolean, reason?: string, detail?: string }}
 */
export function guardPageMatchesJob(job, pageText) {
  const pagePass = readPassNumberFromPage(pageText);
  if (pagePass && job?.passNumber && !samePassNumber(pagePass, job.passNumber)) {
    return {
      ok: false,
      reason: 'PAGE_PASS_NUMBER_MISMATCH',
      detail: `the page shows eTP ${pagePass}, the job is for ${job.passNumber}`,
    };
  }

  const pageVehicle = readVehicleRegFromPage(pageText);
  if (pageVehicle && job?.vehicleReg && !sameVehicle(pageVehicle, job.vehicleReg)) {
    return {
      ok: false,
      reason: 'PAGE_VEHICLE_MISMATCH',
      detail: `the page shows vehicle ${pageVehicle}, the job is for ${job.vehicleReg}`,
    };
  }

  return { ok: true };
}
