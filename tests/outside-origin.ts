/**
 * The same host server under a name that is not the guest's own `localhost`: a guest request to a
 * loopback host reaches the project's ports only (ADR-0676). Chromium resolves `*.localhost` itself.
 */
export function outsideOrigin(origin: string): string {
  const url = new URL(origin);
  url.hostname = 'outside.localhost';
  return url.href.replace(/\/$/, '');
}
