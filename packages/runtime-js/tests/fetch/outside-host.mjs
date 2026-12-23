/**
 * Import before the guest install. A test's own server as the outside: a guest request to a loopback
 * host never leaves the project (ADR-0633). Node's host fetch keeps Node's dispatcher, whose global
 * slot a guest install takes.
 */
const nodeFetch = globalThis.fetch;
await (await nodeFetch('data:,')).text();
const dispatcher = globalThis[Symbol.for('undici.globalDispatcher.1')];

export const outsideHost = 'outside.test';

globalThis.fetch = (url, init) =>
  nodeFetch(String(url).replace(outsideHost, '127.0.0.1'), { ...init, dispatcher });
