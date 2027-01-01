/**
 * Tabs GNB Edge opened for connecting an account.
 * ────────────────────────────────────────────────
 * Only these tabs may be closed or given a countdown by GNB Edge. A portal tab
 * the user opened themselves is never in here, so it is never touched.
 *
 * The ids live in chrome.storage.session: they die with the browser, and the
 * service worker can still read them after it restarts. If anything is unsure
 * (no id, unreadable storage, unknown tab) the tab is treated as NOT ours.
 */

const KEY = 'gnbConnectTabs';

export const PROVIDERS = ['fleetedge', 'ialert', 'wheelseye'];

// Serialise every read-modify-write so two tabs opened at once cannot lose
// each other's entry.
let chain = Promise.resolve();
function withLock(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => {},
    () => {}
  );
  return run;
}

async function readTabs() {
  try {
    const store = await chrome.storage.session.get(KEY);
    const tabs = store?.[KEY];
    return tabs && typeof tabs === 'object' ? { ...tabs } : {};
  } catch {
    return {};
  }
}

async function writeTabs(tabs) {
  try {
    await chrome.storage.session.set({ [KEY]: tabs });
    return true;
  } catch {
    return false;
  }
}

/**
 * Open a sign-in tab and remember it as ours.
 * @param {'fleetedge'|'ialert'|'wheelseye'} provider
 * @param {string} url
 * @returns {Promise<{ success: boolean, tabId?: number, error?: string }>}
 */
export function openConnectTab(provider, url) {
  return withLock(async () => {
    try {
      const tab = await chrome.tabs.create({ url });
      const tabId = tab?.id;
      if (!Number.isInteger(tabId)) return { success: true };
      const tabs = await readTabs();
      tabs[tabId] = { provider, at: Date.now() };
      await writeTabs(tabs);
      return { success: true, tabId };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not open the tab' };
    }
  });
}

/**
 * Is this tab one GNB Edge opened? Unknown tab, wrong provider or any error
 * means "not ours".
 * @param {number|undefined} tabId
 * @param {string} [provider] - when given, the tab must belong to this provider
 */
export async function isConnectTab(tabId, provider) {
  if (!Number.isInteger(tabId)) return false;
  const tabs = await readTabs();
  const entry = tabs[tabId];
  if (!entry || typeof entry !== 'object') return false;
  if (!PROVIDERS.includes(entry.provider)) return false;
  return provider ? entry.provider === provider : true;
}

/** Stop treating a tab as ours (it then behaves like any user-opened tab). */
export function forgetConnectTab(tabId) {
  return withLock(async () => {
    if (!Number.isInteger(tabId)) return false;
    const tabs = await readTabs();
    if (!(tabId in tabs)) return false;
    delete tabs[tabId];
    await writeTabs(tabs);
    return true;
  });
}

/** The saved entry for a tab, or null when the tab is not ours. */
export async function readConnectTab(tabId) {
  if (!Number.isInteger(tabId)) return null;
  const tabs = await readTabs();
  const entry = tabs[tabId];
  if (!entry || typeof entry !== 'object' || !PROVIDERS.includes(entry.provider)) return null;
  return { ...entry };
}

/**
 * Remember that the sign-in on this tab was linked, with the data its success
 * card needs. The portal often navigates after a link, so the fresh page must
 * show the same card instead of asking the user to sign in again.
 */
export function markConnectTabLinked(tabId, linked) {
  return withLock(async () => {
    if (!Number.isInteger(tabId)) return false;
    const tabs = await readTabs();
    const entry = tabs[tabId];
    if (!entry || typeof entry !== 'object') return false;
    tabs[tabId] = { ...entry, linked: { ...(linked || {}), at: Date.now() } };
    return writeTabs(tabs);
  });
}
