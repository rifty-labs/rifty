/** @jest-environment @happy-dom/jest-environment */
test('has the window of happy-dom', () => {
  expect(window).toBe(globalThis);
  window.answer = 42;
  expect(answer).toBe(42);
  expect(navigator.userAgent).toMatch(/jsdom|HappyDOM/);
});
test('builds and queries a document', () => {
  const item = document.createElement('li');
  item.innerHTML = '<b class="name">rifty</b>';
  document.body.append(item);
  expect(document.querySelector('.name').textContent).toBe('rifty');
  expect(item instanceof HTMLElement).toBe(true);
  expect(document.body.innerHTML).toMatchInlineSnapshot(`"<li><b class="name">rifty</b></li>"`);
});
test('dispatches events', () => {
  const box = document.createElement('input');
  box.type = 'checkbox';
  const seen = jest.fn();
  box.addEventListener('click', seen);
  document.body.append(box);
  box.click();
  expect(seen).toHaveBeenCalledTimes(1);
  expect(box.checked).toBe(true);
});
