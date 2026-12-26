import { next } from './typed';

test('typed', () => {
  expect(next(1)).toBe(2);
});
test('a difference below erased types', () => {
  const value: number = next(2);
  expect(value).toBe(4);
});
