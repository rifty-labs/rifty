import { expect, it, vi } from 'vitest';
import { skipTrivia } from './source-trivia.ts';

it('skips spaces and comments when the program has replaced RegExp.prototype.exec', () => {
  const source = 'a /* b */ // c\n  (d)';
  const { exec } = RegExp.prototype;
  const replaced = vi.fn(() => null);
  RegExp.prototype.exec = replaced;
  let at: number;
  try {
    at = skipTrivia(source, 1);
  } finally {
    RegExp.prototype.exec = exec;
  }
  expect([source[at], replaced.mock.calls.length]).toEqual(['(', 0]);
});

it("leaves the program's last match alone", () => {
  /(z)/.exec('z');
  const at = skipTrivia('a /* b */ // c\n  (d)', 1);
  expect([at, RegExp.$1]).toEqual([17, 'z']);
});
