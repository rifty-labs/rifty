const { sum, later, broken } = require('./sum');

test('calls a module', () => {
  expect(sum(1, 2)).toBe(3);
  expect({ a: [1, new Map([[1, 2]])] }).toEqual({ a: [1, new Map([[1, 2]])] });
});
test('awaits', async () => {
  await expect(later()).resolves.toBe('real');
});
test('mocks', () => {
  jest.isolateModules(() => {
    jest.doMock('./sum', () => ({ sum: jest.fn(() => 42) }));
    const mocked = require('./sum');
    expect(mocked.sum(1, 1)).toBe(42);
    expect(mocked.sum).toHaveBeenCalledWith(1, 1);
  });
});
test('fakes the clock', () => {
  jest.useFakeTimers({ now: 1000 });
  const done = jest.fn();
  setTimeout(done, 500);
  jest.advanceTimersByTime(500);
  expect(done).toHaveBeenCalledTimes(1);
  expect(Date.now()).toBe(1500);
  jest.useRealTimers();
});
test('fails on a difference', () => {
  expect({ total: sum(1, 1) }).toEqual({ total: 3 });
});
test('fails on an error', () => {
  broken({});
});
