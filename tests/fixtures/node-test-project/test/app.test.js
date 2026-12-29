const assert = require('node:assert/strict');
const { after, before, beforeEach, describe, it } = require('node:test');
const { createApp } = require('../src/app.js');

describe('notes API', () => {
  const store = new Map();
  let server;
  let base;

  before(async () => {
    server = createApp(store).listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://localhost:${server.address().port}`;
  });
  beforeEach(() => store.clear());
  after(() => new Promise((resolve) => server.close(resolve)));

  it('starts empty', async () => {
    const response = await fetch(`${base}/notes`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  });

  it('keeps a note', async (t) => {
    const post = (body) =>
      fetch(`${base}/notes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    await t.test('says what it made', async () => {
      const response = await post({ text: 'milk' });
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { id: 1, text: 'milk' });
    });
    await t.test('refuses one without text', async () => {
      assert.equal((await post({})).status, 400);
    });
  });

  it('answers 404', async () => {
    assert.equal((await fetch(`${base}/notes/7`)).status, 404);
  });

  it('removes a note', { todo: 'no route yet' }, async () => {
    assert.equal((await fetch(`${base}/notes/1`, { method: 'DELETE' })).status, 204);
  });
});
