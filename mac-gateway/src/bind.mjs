import { isIP } from 'node:net';

const UNSPECIFIED = new Set(['0.0.0.0', '::', '::0']);

export function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1';
}

/**
 * Loopback is the default. A personal-device path must name one address
 * (Tailscale or LAN) and set QSIRI_GATEWAY_ALLOW_REMOTE=1. Never bind every interface.
 */
export function assertBindAllowed(host, allowRemote) {
  if (typeof host !== 'string' || isIP(host) === 0) {
    throw new Error('QSIRI_GATEWAY_HOST must be an IP address');
  }
  if (UNSPECIFIED.has(host)) {
    throw new Error('Refusing to bind all interfaces. Use 127.0.0.1 or one Tailscale or LAN address.');
  }
  if (!isLoopback(host) && allowRemote !== true) {
    throw new Error('Refusing non-loopback bind without QSIRI_GATEWAY_ALLOW_REMOTE=1');
  }
}
