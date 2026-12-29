const { grade, Box, safe } = require('./box.cjs');

test('box', async () => {
  expect([grade(95), grade(10)]).toEqual(['a', 'c']);
  expect(new Box().add(2).v).toBe(3);
  expect(await safe(() => Promise.reject(new Error('x')))).toBe('x');
});
