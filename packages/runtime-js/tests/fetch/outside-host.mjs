/**
 * Import before the guest install. A test's own server as the outside: a guest request to a loopback
 * host never leaves the project (ADR-0676).
 */
const nodeFetch = globalThis.fetch;
// Node's lazy host dispatcher exists before the guest captures it.
await (await nodeFetch('data:,')).text();

export const outsideHost = 'outside.test';

globalThis.fetch = (url, init) => nodeFetch(String(url).replace(outsideHost, '127.0.0.1'), init);
