import { later } from './clock';
import { broken, sum } from './sum';

jest.mock('./clock', () => ({ later: jest.fn((run) => setTimeout(run, 1000)) }));

test('a mocked module and the clock', () => {
  jest.useFakeTimers({ now: 1000 });
  const done = jest.fn();
  later(done);
  expect(later).toHaveBeenCalledWith(done);
  jest.advanceTimersByTime(999);
  expect(done).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(done).toHaveBeenCalledTimes(1);
  expect(Date.now()).toBe(2000);
  jest.useRealTimers();
});
test('functions of the global: replaced by the fake clock, called on `global`', () => {
  jest.useFakeTimers();
  const done = jest.fn();
  queueMicrotask(done);
  jest.runAllTicks();
  expect(done).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
  expect(global.atob(global.btoa('text'))).toBe('text');
  expect(global.structuredClone({ a: [1] })).toEqual({ a: [1] });
  expect(require('node:buffer').atob).toBe(atob);
});
test('the module itself', () => {
  const { later: real } = jest.requireActual('./clock');
  expect(jest.isMockFunction(real)).toBe(false);
  expect(sum(1, 2)).toBe(3);
});
test('import()', async () => {
  const module = await import('./sum');
  expect(module.sum(2, 2)).toBe(4);
});
test('snapshots', () => {
  expect({ list: [1, new Map([['a', 1]])], sum }).toMatchSnapshot();
  expect([sum(1, 1)]).toMatchInlineSnapshot(`
[
  2,
]
`);
});
test.each([
  [1, 1, 2],
  [1, 2, 4],
])('%i + %i', (a, b, expected) => {
  expect(sum(a, b)).toBe(expected);
});
test('a difference', () => {
  expect({ total: sum(1, 1), same: true }).toEqual({ total: 3, same: true });
});
test('an error of a module', () => {
  broken({});
});
