test('leaves a timer that holds its world', () => {
  const mine = { list: new Array(1000) };
  setInterval(() => mine, 1000).unref();
  expect(mine.list.length).toBe(1000);
});
