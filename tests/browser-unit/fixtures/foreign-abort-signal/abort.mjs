// The global AbortController replaced by abort-controller 3.0.0 (no `reason`, no `throwIfAborted`),
// after undici is in, as under Vitest: a Request's own signal is the polyfill's.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const polyfill = createRequire(import.meta.url)('abort-controller');
const outside = readFileSync('outside.txt', 'utf8').trim();
const Native = AbortController;
void Request;
Object.assign(globalThis, {
  AbortController: polyfill.AbortController,
  AbortSignal: polyfill.AbortSignal,
});

const shown = (error) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);
const row = async (name, run) => {
  try {
    console.log(name, JSON.stringify(await run()));
  } catch (error) {
    console.log(name, 'rejects', shown(error));
  }
};
const aborted = (...reason) => {
  const controller = new Native();
  controller.abort(...reason);
  return controller.signal;
};
const later = (...reason) => {
  const controller = new Native();
  setTimeout(() => controller.abort(...reason), 200);
  return controller.signal;
};
const text = async (path, init) => (await fetch(outside + path, init)).text();

console.log(
  'own signal of the polyfill',
  new Request(outside).signal instanceof polyfill.AbortSignal,
);
await row('plain', () => text('/plain'));
await row('aborted before', () => text('/plain', { signal: aborted(new Error('mine')) }));
await row('aborted before, no reason', () => text('/plain', { signal: aborted() }));
await row('aborted at the head', () => text('/hang', { signal: later(new Error('mine')) }));
await row('aborted at the head, no reason', () => text('/hang', { signal: later() }));
await row('aborted in the body', async () => {
  const controller = new Native();
  const answer = await fetch(`${outside}/half`, { signal: controller.signal });
  controller.abort();
  return answer.text();
});
