/** @jest-environment jsdom */
const { readFileSync } = require('node:fs');
const { openPage } = (() => {
  const text = readFileSync(`${__dirname}/page.js`, 'utf8').replace('export function', 'function');
  return new Function(`${text}\nreturn { openPage };`)();
})();

test('a page with a script', () => {
  expect(openPage(window)).toMatchSnapshot();
});

test('fails: the wrong text', () => {
  document.body.innerHTML = '<ul><li>one</li></ul>';
  expect(document.querySelector('li').textContent).toBe('two');
});
