/**
 * eKhanij MP — portal adapter, version 1 (`ekhanij-mp-1`)
 * ────────────────────────────────────────────────────────────────
 * All knowledge about the Madhya Pradesh mineral e-transport permit (eTP)
 * portal (https://ekhanij.mp.gov.in) lives in this one file. When the portal
 * changes — or when the owner's HAR (due 6 Dec) shows the real extend flow —
 * the fix is one file, and the server learns which adapter answered from the
 * `adapterVersion` we report with every session heartbeat.
 *
 * Two rules shape this file:
 *
 * 1. **No `scripting` permission.** The CWS policy check bans it, so the
 *    adapter never touches the DOM itself. It asks the page helper (a content
 *    script living on the portal) to do it, over `chrome.tabs.sendMessage` —
 *    the same message pattern the FleetEdge / iALERT readers use.
 * 2. **Nothing is guessed.** The extend flow is not known yet, so
 *    `extend()` refuses loudly instead of poking at the portal. The verify
 *    flow only uses the public page and the two things the plan pins down:
 *    the URL and the `rbsearchtype` radio meaning "eTP No".
 */

import { createLogger } from '../../logger.js';

const logger = createLogger('EtpAdapter');

export const ADAPTER_VERSION = 'ekhanij-mp-1';
export const PORTAL = 'ekhanij-mp';
export const PORTAL_ORIGIN = 'https://ekhanij.mp.gov.in';
export const LOGIN_URL = `${PORTAL_ORIGIN}/AppPrevious/frmLogin.aspx`;
export const VERIFY_URL = `${PORTAL_ORIGIN}/AppPrevious/Verify_eTP.aspx`;

/** The extend flow is unknown until the owner's HAR lands (6 Dec). */
export const EXTEND_NOT_MAPPED = 'EXTEND_NOT_MAPPED_UNTIL_HAR';

/**
 * The public verify page asks *how* to search first: the radio group
 * `rbsearchtype` chooses between the mobile number and the eTP number.
 * We always search by the eTP number.
 */
export const VERIFY_SEARCH_TYPE = 'eTP No';
export const VERIFY_RADIO_NAME = 'rbsearchtype';
export const VERIFY_RESULT_SELECTOR = 'table';

/**
 * HAR 6 Dec: the element that only exists for a signed-in transporter is not
 * known yet. This placeholder is what the page helper is asked to look for;
 * until the HAR replaces it, the session is reported as LOGGED_OUT rather
 * than guessed either way.
 */
export const LOGGED_IN_SELECTOR = '#ctl00_cp_lblTransporterName';

/**
 * @typedef {object} PageDriver
 * @property {() => Promise<{ id: number, url: string }>} openVerifyTab
 *   Open (or reuse) the public verify page in a background tab.
 * @property {(tabId: number, command: object) => Promise<object>} send
 *   Deliver one command to the page helper in that tab.
 */

/**
 * Default driver — talks to Chrome. `chrome.tabs.sendMessage` fails when no
 * page helper is listening (the helper ships with the HAR); that failure is
 * turned into a named error so the job result says what is missing.
 */
export function createChromeDriver() {
  return {
    async openVerifyTab() {
      const existing = await chrome.tabs.query({ url: `${VERIFY_URL}*` });
      const known = existing?.[0];
      if (known?.id != null) {
        try {
          await chrome.tabs.update(known.id, { url: VERIFY_URL, active: false });
        } catch {
          /* the tab may be gone — fall through and open a new one */
        }
        return { id: known.id, url: VERIFY_URL };
      }
      const tab = await chrome.tabs.create({ url: VERIFY_URL, active: false });
      return { id: tab.id, url: VERIFY_URL };
    },

    async send(tabId, command) {
      try {
        return await chrome.tabs.sendMessage(tabId, command);
      } catch (err) {
        throw new Error(`ETP_PAGE_HELPER_MISSING: ${err.message}`);
      }
    },
  };
}

/**
 * Is this browser signed in to eKhanij?
 *
 * @param {{ id: number }} tab  An eKhanij tab.
 * @param {{ driver?: PageDriver }} opts
 * @returns {Promise<boolean>}
 */
export async function isLoggedIn(tab, { driver = createChromeDriver() } = {}) {
  if (!tab || tab.id == null) return false;
  const res = await driver.send(tab.id, {
    type: 'ETP_PAGE',
    action: 'IS_LOGGED_IN',
    portal: PORTAL,
    adapterVersion: ADAPTER_VERSION,
    loggedInSelector: LOGGED_IN_SELECTOR,
  });
  return res?.loggedIn === true;
}

/**
 * Read the page text before the search runs (best effort — the helper may
 * not be able to read a page it has not seen yet).
 */
async function readCurrentText(driver, tabId) {
  try {
    const res = await driver.send(tabId, {
      type: 'ETP_PAGE',
      action: 'READ_RESULT',
      portal: PORTAL,
      adapterVersion: ADAPTER_VERSION,
      resultSelector: VERIFY_RESULT_SELECTOR,
    });
    return typeof res?.pageText === 'string' ? res.pageText : '';
  } catch {
    return '';
  }
}

/**
 * Verify one eTP number on the public page.
 *
 * The page is an ASP.NET postback form: pick the "eTP No" radio, type the
 * number, post it, then read the result table. The raw table text goes back
 * to the server, which is the only thing that parses the pass fields.
 *
 * @param {string} passNumber
 * @param {{ driver?: PageDriver, tabId?: number }} opts
 * @returns {Promise<{ passNumber: string, pageTextBefore: string, pageTextAfter: string }>}
 */
export async function verify(passNumber, { driver = createChromeDriver(), tabId = null } = {}) {
  if (!passNumber) throw new Error('passNumber is required');

  const tab = tabId != null ? { id: tabId, url: VERIFY_URL } : await driver.openVerifyTab();
  const pageTextBefore = await readCurrentText(driver, tab.id);

  const res = await driver.send(tab.id, {
    type: 'ETP_PAGE',
    action: 'VERIFY',
    portal: PORTAL,
    adapterVersion: ADAPTER_VERSION,
    url: VERIFY_URL,
    radioName: VERIFY_RADIO_NAME,
    searchType: VERIFY_SEARCH_TYPE,
    passNumber: String(passNumber),
    resultSelector: VERIFY_RESULT_SELECTOR,
  });

  if (!res || res.ok === false) {
    throw new Error(`ETP_VERIFY_FAILED: ${res?.error || 'the page helper returned nothing'}`);
  }

  return {
    passNumber: String(passNumber),
    pageTextBefore,
    pageTextAfter: typeof res.pageText === 'string' ? res.pageText : '',
  };
}

/**
 * Extend one pass on the portal.
 *
 * NOT MAPPED YET. The extend URL, the form fields (reason, extra hours) and
 * how many times a pass may be extended are all unknown until the owner's HAR
 * arrives on 6 Dec. Rather than guess at the portal we refuse loudly — the
 * job is reported to the server as REFUSED with this reason, and the ladder
 * keeps telling the owner to extend by hand.
 *
 * @param {object} job  The claimed job ({ id, passNumber, vehicleReg, inputs }).
 * @throws {Error} Always, with message EXTEND_NOT_MAPPED_UNTIL_HAR.
 */
export async function extend(job) {
  logger.info('Extend refused — the portal flow is not mapped yet', {
    passNumber: job?.passNumber ?? null,
  });
  throw new Error(EXTEND_NOT_MAPPED);
}
