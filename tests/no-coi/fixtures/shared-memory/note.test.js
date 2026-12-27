import { expect, test } from 'vitest';

test('a failed test shows its place and the difference', () => {
  document.body.innerHTML = '<b>1</b>';
  expect(document.body.textContent).toBe('2');
});
