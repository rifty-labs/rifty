import { Writable } from '@riftydev/io';
import { expect, it } from 'vitest';
import { referenceChildPipe } from './child-pipe-reference.ts';
import { activeRefs } from './event-loop-keepalive.ts';

it("a child's stdin holds the loop while a write or its end is under way, and idle does not", async () => {
  const done: ((error?: Error | null) => void)[] = [];
  const stdin = new Writable({
    write: (_chunk, _encoding, cb) => void done.push(cb),
    final: (cb) => void done.push(cb),
  });
  const idle = activeRefs();
  referenceChildPipe(stdin, true);
  expect(activeRefs()).toBe(idle);
  stdin.write('x');
  expect(activeRefs()).toBe(idle + 1);
  done.shift()?.();
  expect(activeRefs()).toBe(idle);
  const finished = new Promise((resolve) => stdin.once('finish', () => resolve(activeRefs())));
  stdin.end();
  await new Promise((resolve) => setTimeout(resolve));
  expect(activeRefs()).toBe(idle + 1);
  done.shift()?.();
  await finished;
  await new Promise((resolve) => setTimeout(resolve));
  expect(activeRefs()).toBe(idle);
});
