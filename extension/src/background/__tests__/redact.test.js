import { describe, it, expect } from 'vitest';
import { redactText, REDACTED } from '../redact.js';

describe('redactText', () => {
  it('removes a JWT anywhere in the text', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r';
    const out = redactText(`link failed with ${jwt} for account`);
    expect(out).not.toContain('eyJ');
    expect(out).toContain(REDACTED);
    expect(out).toContain('link failed with');
  });

  it('removes a Bearer value', () => {
    const out = redactText('header Authorization: Bearer abc123def456ghi789');
    expect(out).not.toContain('abc123def456ghi789');
  });

  it('removes long hex and base64 secrets', () => {
    const hex = 'a3f1'.repeat(12); // 48 hex chars
    const b64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODkw';
    const out = redactText(`key ${hex} and ${b64}`);
    expect(out).not.toContain(hex);
    expect(out).not.toContain(b64);
  });

  it('removes emails', () => {
    expect(redactText('user ajit@example.com signed in')).not.toContain('ajit@example.com');
  });

  it('removes Indian phone numbers', () => {
    expect(redactText('mobile 9876543210 signed in')).not.toContain('9876543210');
    expect(redactText('mobile +91 9876543210 signed in')).not.toContain('9876543210');
  });

  it('removes the values of secret and personal keys in JSON-ish text', () => {
    const keys = [
      'password',
      'token',
      'refreshToken',
      'accessToken',
      'authorization',
      'cookie',
      'otp',
      'email',
      'phone',
      'mobile',
      'name',
      'username',
      'firstName',
      'lastName',
    ];
    for (const key of keys) {
      const out = redactText(`{"${key}":"super-secret-value"}`);
      expect(out, key).not.toContain('super-secret-value');
      expect(out, key).toContain(REDACTED);
    }
  });

  it('keeps what support needs: Mongo ids, truck counts, dates and timestamps', () => {
    const mongoId = '507f1f77bcf86cd799439011';
    const line = `account ${mongoId} pulled 64 trucks at 2027-01-01T09:05:45.000Z (2027-01-01)`;
    const out = redactText(line);
    expect(out).toContain(mongoId);
    expect(out).toContain('64 trucks');
    expect(out).toContain('2027-01-01T09:05:45.000Z');
    expect(out).toContain('2027-01-01');
  });

  it.each(['authToken', 'csrf_token', 'clientSecret', 'friendlyName', 'displayName'])(
    'removes the value of %s',
    (key) => {
      expect(redactText(JSON.stringify({ [key]: 'Ajit-12', count: 14 }))).not.toContain('Ajit-12');
      expect(redactText(JSON.stringify({ [key]: 'Ajit-12', count: 14 }))).toContain('14');
    }
  );

  it.each(['919876543210', '09876543210', '98765 43210', '987-654-3210', '+91-98765-43210'])(
    'removes the phone number %s',
    (n) => expect(redactText(`call ${n} now`)).toBe(`call ${REDACTED} now`)
  );

  it('handles escaped JSON, escaped quotes and url-safe base64', () => {
    expect(redactText(JSON.stringify(JSON.stringify({ name: 'Ajit Singh' })))).not.toMatch(/Ajit|Singh/);
    expect(redactText(JSON.stringify({ password: 'ab"cd-rest' }))).not.toMatch(/rest/);
    expect(redactText('sid a1B2c3D4-e5F6g7H8_i9J0k1L2-m3N4o5P6')).toBe(`sid ${REDACTED}`);
  });

  it('keeps counts beside dates, ms timestamps and ids with long digit runs', () => {
    const line = '64 2027-01-01 at 1798775319063 id 507f9876543210cd79943901';
    expect(redactText(line)).toBe(line);
  });

  it('truncates very long text', () => {
    const out = redactText('x'.repeat(5000));
    expect(out.length).toBeLessThanOrEqual(1901);
  });

  it('returns an empty string for anything that is not a string', () => {
    expect(redactText(undefined)).toBe('');
    expect(redactText(42)).toBe('');
  });
});
