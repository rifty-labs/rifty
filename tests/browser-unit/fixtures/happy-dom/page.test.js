import { expect, test } from 'vitest';

test('a form, storage, observers, styles', async () => {
  document.body.innerHTML = '<form><input name="a" value="1"><button>go</button></form>';
  const sent = [];
  document.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    sent.push(...new FormData(event.target));
  });
  document.querySelector('button').click();
  expect(sent).toEqual([['a', '1']]);

  localStorage.setItem('k', 'v');
  expect(localStorage.getItem('k')).toBe('v');
  location.hash = '#x';
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const changes = await new Promise((resolve) => {
    new MutationObserver(resolve).observe(document.body, { childList: true });
    document.body.append('text');
  });
  expect(changes).toHaveLength(1);
  expect({
    href: location.href,
    window: [String(window), window === globalThis],
    display: getComputedStyle(document.body).display,
    body: document.body,
  }).toMatchSnapshot();
});

test('fails: other markup', () => {
  document.body.innerHTML = '<b>1</b>';
  expect(document.body.innerHTML).toBe('<b>2</b>');
});
