import { type PortRegistration, portRegistration } from '../port-registrations.ts';

/** Loopback hosts: the realm's port registry is their whole network (ADR-0180). */
const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '::1', '[::1]']);

// Whole 127.0.0.0/8 block is loopback (Node connects any 127.x.y.z locally).
// The http client routes it to the port registry; a TLS connection to it is refused.
export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (LOOPBACK_HOSTS.has(lower)) return true;
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (/^127(\.\d{1,3}){3}$/.test(mapped)) return true;
    const parts = mapped.split(':');
    if (parts.length === 2) {
      const hi = Number.parseInt(parts[0] ?? '', 16);
      const lo = Number.parseInt(parts[1] ?? '', 16);
      if (Number.isInteger(hi) && Number.isInteger(lo)) {
        const firstOctet = (hi >> 8) & 0xff;
        return firstOctet === 127;
      }
    }
  }
  return /^127(\.\d{1,3}){3}$/.test(lower);
}

type ClientRoute =
  | { kind: 'local'; port: number; registration: PortRegistration }
  | { kind: 'refused'; address: string; port: number }
  | { kind: 'fetch' };

/**
 * Route an outgoing client request. `http:` + loopback host: a registered port
 * dispatches in-process; an unregistered one is a dead end (the registry is the
 * realm's whole network namespace), surfaced as Node-shaped `ECONNREFUSED`
 * instead of leaking to the host machine's real loopback. Anything else
 * (external hosts, `https:`) keeps real `fetch` egress.
 */
export function routeClientRequest(url: string): ClientRoute {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'fetch' };
  }
  if (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) return { kind: 'fetch' };
  const port = parsed.port === '' ? 80 : Number(parsed.port);
  if (!Number.isInteger(port)) return { kind: 'fetch' };
  const registration = portRegistration(port);
  if (registration) return { kind: 'local', port, registration };
  const address = parsed.hostname.includes(':') ? '::1' : '127.0.0.1';
  return { kind: 'refused', address, port };
}
