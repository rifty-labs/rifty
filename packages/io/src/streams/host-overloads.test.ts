import { expect, it } from 'vitest';
import { Readable, Writable, finished, pipeline } from '../index.ts';

it('keeps callback-free ESM helpers awaitable for host consumers', async () => {
  let text = '';
  const sink = new Writable({
    write(chunk, _encoding, done) {
      text += String(chunk);
      done();
    },
  });
  const closed = finished(sink);
  const copied = pipeline(Readable.from(['hello']), sink);
  await expect(copied).resolves.toBeUndefined();
  await expect(closed).resolves.toBeUndefined();
  expect(text).toBe('hello');
});
