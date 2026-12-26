/** @jest-environment jsdom */
test('a document', () => {
  document.body.innerHTML = '<button id="b">hi</button>';
  const button = document.getElementById('b');
  const seen = jest.fn();
  button.addEventListener('click', seen);
  button.click();
  expect(seen).toHaveBeenCalledTimes(1);
  expect(button).toBeInstanceOf(HTMLElement);
  expect(button).toMatchSnapshot();
});
test('a difference in it', () => {
  expect(document.querySelector('#b').textContent).toBe('bye');
});
