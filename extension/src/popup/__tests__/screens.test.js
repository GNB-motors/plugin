import { describe, it, expect, vi, afterEach } from 'vitest';
import HomeScreen from '../HomeScreen.jsx';
import AccountScreen from '../AccountScreen.jsx';
import ConnectScreen from '../ConnectScreen.jsx';
import { buildAccountsModel } from '../accountsModel.js';

const NOW = new Date('2026-12-27T10:00:00Z').getTime();
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function children(node) {
  const c = node?.props?.children;
  if (c === undefined || c === null) return [];
  return (Array.isArray(c) ? c.flat(Infinity) : [c]).filter((n) => n !== null && n !== false);
}

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of children(node)) walk(child, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  // The screens are plain function components, so they can be read through.
  const el = typeof node.type === 'function' ? node.type(node.props) : node;
  return children(el).map(textOf).join('');
}

function findButton(tree, label) {
  return walk(tree).find(
    (n) => typeof n.type === 'string' && n.type === 'button' && textOf(n).includes(label)
  );
}

function rowFor(tree, name) {
  return walk(tree).find(
    (n) =>
      typeof n.type === 'string' &&
      n.type === 'div' &&
      String(n.props.className).includes('acct-row') &&
      textOf(n).includes(name)
  );
}

// Every fixture goes through the real model, so a screen can never be tested
// against a shape the model does not produce.
function build(overrides = {}) {
  return buildAccountsModel({
    fleetEdge: { accounts: [], pull: { nextRunAt: iso(NOW + 26 * MIN) } },
    ialert: { accounts: [] },
    wheelseye: { accounts: [] },
    now: NOW,
    ...overrides,
  });
}

const FE_OK = {
  accountId: 'fe1',
  friendlyName: 'Northern Depot',
  vehicleCount: 64,
  lastPullAt: iso(NOW - 4 * MIN),
  expiresAt: iso(NOW + 30 * DAY),
  refreshExpiresAt: iso(NOW + 20 * DAY),
  status: 'ACTIVE',
};

const WE_BROKEN = {
  accountId: 'we1',
  friendlyName: 'City Fleet',
  vehicleCount: 14,
  status: 'NEEDS_REAUTH',
};

const IA_QUIET = {
  accountId: 'ia1',
  friendlyName: 'Quiet Depot',
  vehicleCount: 14,
  status: 'ACTIVE',
  lastDataAt: iso(NOW - 5 * DAY),
};

const FE_DISABLED = {
  ...FE_OK,
  accountId: 'fe2',
  friendlyName: 'Closed Depot',
  accountStatus: 'DISABLED',
};

const home = (model, props = {}) =>
  HomeScreen({
    summary: model.summary,
    accounts: model.accounts,
    now: NOW,
    tasks: null,
    onOpenAccount: vi.fn(),
    onFix: vi.fn(),
    onConnect: vi.fn(),
    ...props,
  });

const accountScreen = (account, props = {}) =>
  AccountScreen({
    account,
    now: NOW,
    onBack: vi.fn(),
    onFix: vi.fn(),
    onCheckNow: vi.fn(),
    onDisconnect: vi.fn(),
    rename: null,
    onRenameStart: vi.fn(),
    ...props,
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HomeScreen', () => {
  it('starts the provider reconnect when Fix is pressed', () => {
    const model = build({ wheelseye: { accounts: [WE_BROKEN] } });
    const onFix = vi.fn();
    const tree = home(model, { onFix });
    findButton(tree, 'Fix').props.onClick();
    expect(onFix).toHaveBeenCalledWith(model.accounts[0]);
    expect(model.accounts[0].state).toBe('broken');
  });

  it('has no Fix button on an account that is sending data', () => {
    const tree = home(build({ fleetEdge: { accounts: [FE_OK], pull: {} } }));
    expect(findButton(tree, 'Fix')).toBeUndefined();
  });

  it('opens the account when its row is tapped', () => {
    const model = build({ fleetEdge: { accounts: [FE_OK], pull: {} } });
    const onOpenAccount = vi.fn();
    const tree = home(model, { onOpenAccount });
    walk(tree)
      .find((n) => n.type === 'button' && String(n.props.className).includes('acct-main'))
      .props.onClick();
    expect(onOpenAccount).toHaveBeenCalledWith(model.accounts[0]);
  });

  it('shows a quiet account as amber, with no tick and no Fix', () => {
    const model = build({ ialert: { accounts: [IA_QUIET] } });
    const tree = home(model);
    expect(model.accounts[0].state).toBe('quiet');
    expect(model.summary.headline).toBe('1 account has gone quiet');
    expect(model.summary.lines[0]).toBe('Signed in, but no new data since 22 Dec.');
    expect(String(rowFor(tree, 'Quiet Depot').props.className)).toContain('acct-row--quiet');
    expect(textOf(tree)).toContain('14 trucks · no new data since 22 Dec');
    expect(findButton(tree, 'Fix')).toBeUndefined();
    expect(walk(tree).some((n) => String(n.props?.className).includes('acct-tick'))).toBe(false);
  });

  it('gives a disabled account no Fix button', () => {
    const model = build({ fleetEdge: { accounts: [FE_DISABLED], pull: {} } });
    const tree = home(model);
    expect(model.accounts[0].state).toBe('broken');
    expect(model.accounts[0].reason).toBe('Disabled by admin');
    expect(findButton(tree, 'Fix')).toBeUndefined();
  });

  it('hides the audit line when the backend status failed', () => {
    const model = build({ fleetEdge: { accounts: [FE_OK], pull: {} } });
    expect(textOf(home(model, { tasks: null }))).not.toContain('Audit tasks');
    expect(
      textOf(home(model, { tasks: { pending: 2, inProgress: 1, completed: 9, flagged: 0 } }))
    ).toContain('Audit tasks');
  });
});

describe('AccountScreen', () => {
  it('goes back when Back is pressed', () => {
    const model = build({ fleetEdge: { accounts: [FE_OK], pull: { nextRunAt: iso(NOW + 26 * MIN) } } });
    const onBack = vi.fn();
    const tree = accountScreen(model.accounts[0], { onBack });
    walk(tree)
      .find((n) => n.props?.['aria-label'] === 'Back')
      .props.onClick();
    expect(onBack).toHaveBeenCalled();
  });

  it('shows next check for FleetEdge and nothing invented for WheelsEye', () => {
    const fe = build({ fleetEdge: { accounts: [FE_OK], pull: { nextRunAt: iso(NOW + 26 * MIN) } } });
    const we = build({ wheelseye: { accounts: [WE_BROKEN] } });
    const feTree = accountScreen(fe.accounts[0]);
    const weTree = accountScreen(we.accounts[0]);
    expect(textOf(feTree)).toContain('Next check');
    expect(textOf(feTree)).toContain('Check now');
    expect(textOf(weTree)).not.toContain('Next check');
    expect(textOf(weTree)).not.toContain('Check now');
    expect(textOf(weTree)).not.toContain('Rename');
  });

  it('offers neither Fix nor a sign-in hint for a disabled account', () => {
    const model = build({ fleetEdge: { accounts: [FE_DISABLED], pull: {} } });
    const tree = accountScreen(model.accounts[0]);
    expect(textOf(tree)).toContain('Disabled by admin');
    expect(findButton(tree, 'Fix')).toBeUndefined();
    expect(textOf(tree)).not.toContain('Sign in again');
  });
});

describe('ConnectScreen', () => {
  it('asks for the host permission inside the click, then connects', async () => {
    const request = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal('chrome', { permissions: { request } });
    const onPick = vi.fn();
    const tree = ConnectScreen({ onBack: vi.fn(), onPick });
    findButton(tree, 'Tata FleetEdge').props.onClick();
    expect(request).toHaveBeenCalledWith({
      origins: [
        'https://fleetedge.home.tatamotors/*',
        'https://cvpauth.api.tatamotors/*',
      ],
    });
    await Promise.resolve();
    expect(onPick).toHaveBeenCalledWith('fleetedge', true);
  });

  it('passes a refused permission on, so nothing opens', async () => {
    vi.stubGlobal('chrome', { permissions: { request: () => Promise.resolve(false) } });
    const onPick = vi.fn();
    const tree = ConnectScreen({ onBack: vi.fn(), onPick });
    findButton(tree, 'Tata FleetEdge').props.onClick();
    await Promise.resolve();
    expect(onPick).toHaveBeenCalledWith('fleetedge', false);
  });

  it('reports a rejected permission request instead of throwing', async () => {
    vi.stubGlobal('chrome', {
      permissions: { request: () => Promise.reject(new Error('prompt closed')) },
    });
    const onPick = vi.fn();
    const onError = vi.fn();
    const tree = ConnectScreen({ onBack: vi.fn(), onPick, onError });
    findButton(tree, 'Tata FleetEdge').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    expect(onPick).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('prompt closed');
  });

  it('does not start a second connect while one is running', () => {
    const request = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal('chrome', { permissions: { request } });
    const onPick = vi.fn();
    const tree = ConnectScreen({ onBack: vi.fn(), onPick, busy: true });
    findButton(tree, 'Tata FleetEdge').props.onClick();
    findButton(tree, 'WheelsEye').props.onClick();
    expect(request).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('connects the other portals without a permission prompt and goes back', () => {
    const request = vi.fn();
    vi.stubGlobal('chrome', { permissions: { request } });
    const onPick = vi.fn();
    const onBack = vi.fn();
    const tree = ConnectScreen({ onBack, onPick });
    findButton(tree, 'WheelsEye').props.onClick();
    expect(onPick).toHaveBeenCalledWith('wheelseye', true);
    expect(request).not.toHaveBeenCalled();
    walk(tree)
      .find((n) => n.props?.['aria-label'] === 'Back')
      .props.onClick();
    expect(onBack).toHaveBeenCalled();
  });
});
