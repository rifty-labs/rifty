import { expect, test } from 'vitest';
import { openPage } from './page.js';

test('a page with a script', () => {
  expect(openPage(globalThis.jsdom.window)).toMatchSnapshot();
});
