// What rifty's session does not do says so by name; Node's own answers: parity `inspector/coverage-session`.
import { expect, it } from 'vitest';
import '../index.ts';
import { sessionClass } from './session.ts';

type Session = {
  connect(): void;
  disconnect(): void;
  on(name: string, listener: () => void): Session;
  once(name: string, listener: () => void): Session;
  addListener(name: string, listener: () => void): Session;
  prependOnceListener(name: string, listener: () => void): Session;
  listenerCount(name: string): number;
  post(method: string, params?: object): unknown;
};
const session = (): Session => {
  const made = new (sessionClass(false))() as Session;
  made.connect();
  return made;
};

it.each([
  'Debugger.scriptParsed',
  'Debugger.paused',
  'inspectorNotification',
  'Runtime.consoleAPICalled',
])('no event comes, so listening for %s is refused', (name) => {
  const it = session();
  for (const add of ['on', 'once', 'addListener', 'prependOnceListener'] as const)
    expect(() => it[add](name, () => undefined)).toThrow(`inspector.Session.on('${name}')`);
  expect(it.listenerCount(name)).toBe(0);
});

it.each([
  'Runtime.evaluate',
  'Debugger.pause',
  'HeapProfiler.takeHeapSnapshot',
  'Profiler.start',
  'Nope',
])('%s is refused by name', (method) =>
  expect(() => session().post(method)).toThrow(`inspector.Session.post('${method}')`),
);

it('coverage of calls alone, or in a second session at once, is refused', () => {
  const [one, two] = [session(), session()];
  for (const it of [one, two]) it.post('Profiler.enable');
  expect(() => one.post('Profiler.startPreciseCoverage', { callCount: true })).toThrow('only with');
  const both = { callCount: true, detailed: true };
  one.post('Profiler.startPreciseCoverage', both);
  expect(() => two.post('Profiler.startPreciseCoverage', both)).toThrow('one session at a time');
  one.disconnect();
  two.post('Profiler.startPreciseCoverage', both);
  two.disconnect();
});
