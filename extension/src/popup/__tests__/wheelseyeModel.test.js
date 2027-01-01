import { describe, it, expect } from 'vitest';
import {
  wheelseyeBadge,
  wheelseyeAccountName,
  describeWheelseyeProblem,
  describeConnectResult,
} from '../wheelseyeModel.js';

describe('wheelseyeModel.wheelseyeBadge', () => {
  it('admin DISABLED wins over session state', () => {
    expect(wheelseyeBadge({ accountStatus: 'DISABLED', status: 'ACTIVE' })).toEqual({
      label: 'Disabled by admin',
      tone: 'muted',
    });
  });
  it('AUTH_FAILED account needs reconnect', () => {
    expect(wheelseyeBadge({ accountStatus: 'AUTH_FAILED' }).tone).toBe('crit');
  });
  it('NEEDS_REAUTH is always "Reconnect needed" (no renewing state — WheelsEye has no refresh)', () => {
    expect(wheelseyeBadge({ status: 'NEEDS_REAUTH' })).toEqual({
      label: 'Reconnect needed',
      tone: 'crit',
    });
  });
  it('ACTIVE is Connected', () => {
    expect(wheelseyeBadge({ status: 'ACTIVE' })).toEqual({ label: 'Connected', tone: 'ok' });
  });
  it('unknown falls back to muted', () => {
    expect(wheelseyeBadge({}).tone).toBe('muted');
  });
});

describe('wheelseyeModel.wheelseyeAccountName', () => {
  it('prefers friendlyName, then external id, then a generic label', () => {
    expect(wheelseyeAccountName({ friendlyName: 'WheelsEye — 42' })).toBe('WheelsEye — 42');
    expect(wheelseyeAccountName({ externalAccountId: '42' })).toBe('WheelsEye account 42');
    expect(wheelseyeAccountName({})).toBe('WheelsEye account');
  });
});

describe('wheelseyeModel.describeWheelseyeProblem', () => {
  it('404 tells the user their server lacks WheelsEye support', () => {
    expect(describeWheelseyeProblem(404, '')).toMatch(/doesn't support WheelsEye/i);
  });
  it('401 asks them to sign in to GNB', () => {
    expect(describeWheelseyeProblem(401, '')).toMatch(/sign in to gnb/i);
  });
  it('never echoes a raw network/timeout message (could carry the URL)', () => {
    expect(describeWheelseyeProblem(null, 'Request timed out after 10000ms https://x')).toMatch(
      /can't reach the gnb server/i
    );
  });
});

describe('wheelseyeModel.describeConnectResult', () => {
  it('LINKED says connected and warns it cannot self-renew', () => {
    const r = describeConnectResult({ state: 'LINKED' });
    expect(r.kind).toBe('ok');
    expect(r.text).toMatch(/connected/i);
    expect(r.text).toMatch(/can't renew/i);
  });
  it('WAITING (opened) says WheelsEye is open', () => {
    expect(describeConnectResult({ state: 'WAITING', tab: 'opened' }).text).toMatch(/is open/i);
    expect(describeConnectResult({ state: 'WAITING', tab: 'opened' }).text).toMatch(
      /sign in there and gnb edge connects by itself/i
    );
  });
  it('WAITING fresh ("Add") asks for the other account', () => {
    expect(describeConnectResult({ state: 'WAITING', tab: 'opened', fresh: true }).text).toBe(
      'WheelsEye is open. Sign in with the other account.'
    );
  });
  it('anything else is an error sentence', () => {
    expect(describeConnectResult({ error: 'boom' }).kind).toBe('err');
  });
});
