import { describe, expect, it, jest, afterEach } from '@jest/globals';
import type { LookupAddress } from 'node:dns';
import {
  isRefusedAddress,
  pinnedLookup,
  resolveTarget,
  targetDeps,
} from '../../src/core/targetAddress.js';

describe('isRefusedAddress', () => {
  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '169.254.169.254',
    '169.254.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '::',
    '::1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::FFFF:10.0.0.1',
    '::ffff:a9fe:a9fe',
    '192.0.0.1',
    '198.18.0.1',
    '198.19.255.255',
    '224.0.0.1',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    'ff02::1',
    'fe80::1%eth0',
    '::127.0.0.1',
    '::a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b::10.0.0.1',
    '64:ff9b:1::8.8.8.8',
    '2002:7f00:1::',
    '2002:a9fe:a9fe::1',
    'not-an-ip',
  ])('refuses %s', ip => {
    expect(isRefusedAddress(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '100.63.255.255',
    '100.128.0.0',
    '172.15.255.255',
    '172.32.0.1',
    '192.169.0.1',
    '192.0.1.1',
    '198.20.0.1',
    '223.255.255.255',
    '2001:4860:4860::8888',
    '2a00:1450::1',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
    '64:ff9b::808:808',
    '2002:808:808::1',
  ])('accepts %s', ip => {
    expect(isRefusedAddress(ip)).toBe(false);
  });
});

describe('resolveTarget', () => {
  const originalLookup = targetDeps.lookup;

  afterEach(() => {
    targetDeps.lookup = originalLookup;
  });

  const stub = (addresses: LookupAddress[]) => {
    const lookup = jest.fn(async (_host: string) => addresses);
    targetDeps.lookup = lookup;
    return lookup;
  };

  it('returns every address when all are public', async () => {
    const lookup = stub([
      { address: '2001:db8::1', family: 6 },
      { address: '203.0.113.10', family: 4 },
    ]);
    await expect(resolveTarget('www.example.com')).resolves.toEqual([
      { address: '2001:db8::1', family: 6 },
      { address: '203.0.113.10', family: 4 },
    ]);
    expect(lookup).toHaveBeenCalledWith('www.example.com');
  });

  it('refuses a host when one of its addresses is private', async () => {
    stub([
      { address: '203.0.113.10', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ]);
    await expect(resolveTarget('www.example.com')).rejects.toThrow(
      'www.example.com resolves to a private address. Only public routes can be profiled.'
    );
  });

  it('accepts a private address when allowPrivate is true', async () => {
    stub([{ address: '127.0.0.1', family: 4 }]);
    await expect(resolveTarget('localhost', true)).resolves.toEqual([
      { address: '127.0.0.1', family: 4 },
    ]);
  });

  it('strips the brackets of an IPv6 host', async () => {
    const lookup = stub([{ address: '::1', family: 6 }]);
    await expect(resolveTarget('[::1]')).rejects.toThrow('[::1] resolves to a private address');
    expect(lookup).toHaveBeenCalledWith('::1');
  });

  it('throws ENOTFOUND when the host has no address', async () => {
    stub([]);
    await expect(resolveTarget('none.example.com')).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });

  it('resolves an IP literal with the real lookup', async () => {
    await expect(resolveTarget('127.0.0.1', true)).resolves.toEqual([
      { address: '127.0.0.1', family: 4 },
    ]);
  });
});

describe('pinnedLookup', () => {
  const checked: LookupAddress[] = [
    { address: '2001:db8::1', family: 6 },
    { address: '203.0.113.10', family: 4 },
  ];

  it('returns every checked address when called with all: true', () => {
    const callback = jest.fn();
    pinnedLookup(checked)('other.example.com', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, checked);
  });

  it('returns the first checked address when called without all', () => {
    const callback = jest.fn();
    pinnedLookup(checked)('other.example.com', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '2001:db8::1', 6);
  });
});
