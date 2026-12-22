/**
 * @fileoverview Address checks for requests that the server sends to an environment route.
 *
 * A tool that sends a request to a URL that the caller names must not reach a private address
 * (SSRF). This module refuses private, loopback, link-local, unique-local and unspecified
 * addresses, and pins the request to the address that it checked, so that a second DNS answer
 * cannot change it.
 */

import { promises as dnsPromises, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { ClientError } from './errorReporting.js';

const refused = new BlockList();
// IPv4: unspecified, private, loopback, link-local (with 169.254.169.254) and shared (CGNAT).
refused.addSubnet('0.0.0.0', 8, 'ipv4');
refused.addSubnet('10.0.0.0', 8, 'ipv4');
refused.addSubnet('100.64.0.0', 10, 'ipv4');
refused.addSubnet('127.0.0.0', 8, 'ipv4');
refused.addSubnet('169.254.0.0', 16, 'ipv4');
refused.addSubnet('172.16.0.0', 12, 'ipv4');
refused.addSubnet('192.168.0.0', 16, 'ipv4');
// IPv4: IETF protocol assignments, benchmarking, multicast and reserved (with broadcast).
refused.addSubnet('192.0.0.0', 24, 'ipv4');
refused.addSubnet('198.18.0.0', 15, 'ipv4');
refused.addSubnet('224.0.0.0', 4, 'ipv4');
refused.addSubnet('240.0.0.0', 4, 'ipv4');
// IPv6: unspecified, loopback, link-local, unique-local, multicast and local-use NAT64.
refused.addAddress('::', 'ipv6');
refused.addAddress('::1', 'ipv6');
refused.addSubnet('fe80::', 10, 'ipv6');
refused.addSubnet('fc00::', 7, 'ipv6');
refused.addSubnet('ff00::', 8, 'ipv6');
refused.addSubnet('64:ff9b:1::', 48, 'ipv6');

/** The 16 bytes of a valid IPv6 address. */
function ipv6Bytes(ip: string): number[] {
  let text = ip.replace(/%.*$/, '');
  const dotted = text.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) {
    const [a, b, c, d] = dotted[2].split('.').map(Number);
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const groups = (part: string | undefined): string[] => (part ? part.split(':') : []);
  const left = groups(head);
  const right = groups(tail);
  const all =
    tail === undefined
      ? left
      : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  return all.flatMap(group => {
    const value = parseInt(group, 16);
    return [value >> 8, value & 0xff];
  });
}

/**
 * The IPv4 address embedded in an IPv6 address, if any: IPv4-mapped (`::ffff:a.b.c.d`),
 * IPv4-compatible (`::a.b.c.d`), NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`).
 */
function embeddedIpv4(ip: string): string | undefined {
  const bytes = ipv6Bytes(ip);
  const zero = (from: number, to: number): boolean => bytes.slice(from, to).every(b => b === 0);
  let ipv4: number[] | undefined;
  if (zero(0, 10) && ((bytes[10] === 0xff && bytes[11] === 0xff) || zero(10, 12))) {
    ipv4 = bytes.slice(12, 16);
  } else if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    zero(4, 12)
  ) {
    ipv4 = bytes.slice(12, 16);
  } else if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    ipv4 = bytes.slice(2, 6);
  }
  return ipv4?.join('.');
}

/**
 * Whether a request must not go to this address. A string that is not an IP address is refused.
 */
export function isRefusedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    return refused.check(ip, 'ipv4');
  }
  if (family === 6) {
    const ipv4 = embeddedIpv4(ip);
    return ipv4 === undefined
      ? refused.check(ip.replace(/%.*$/, ''), 'ipv6')
      : refused.check(ipv4, 'ipv4');
  }
  return true;
}

/** The DNS lookup, replaceable in tests. */
export const targetDeps = {
  lookup: (host: string): Promise<LookupAddress[]> => dnsPromises.lookup(host, { all: true }),
};

/**
 * Resolves a host to all its addresses and returns them all, so that Node can fall back from one
 * address family to the other. Unless `allowPrivate` is true, throws if any address is refused:
 * a host with one public and one private address is refused.
 *
 * @param host - A host name or an IP address; an IPv6 address may be in brackets, as in a URL
 */
export async function resolveTarget(host: string, allowPrivate = false): Promise<LookupAddress[]> {
  const bare = host.replace(/^\[(.*)\]$/, '$1');
  const addresses = await targetDeps.lookup(bare);
  if (addresses.length === 0) {
    throw Object.assign(new Error(`${host} has no address.`), { code: 'ENOTFOUND' });
  }
  if (!allowPrivate && addresses.some(({ address }) => isRefusedAddress(address))) {
    throw new ClientError(
      `${host} resolves to a private address. Only public routes can be profiled.`
    );
  }
  return addresses;
}

/**
 * The `lookup` option of `http.request`/`https.request` that returns only the checked addresses.
 * Node calls it with `{ all: true }` when `autoSelectFamily` is on (the default), else without:
 * then only the first address is used.
 */
export function pinnedLookup(addresses: LookupAddress[]): LookupFunction {
  return ((_hostname, options, callback) => {
    if (options?.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  }) as LookupFunction;
}
