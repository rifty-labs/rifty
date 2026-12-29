test('lets everything go', () => {
  const list = new Array(1000).fill({ a: 1 });
  expect(list.length).toBe(1000);
});
