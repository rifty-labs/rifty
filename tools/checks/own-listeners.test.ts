import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { check, scan, unmarked } from './own-listeners.mjs';

describe('check:own-listeners', () => {
  it('sees an unmarked listener', () => {
    for (const [code, count] of [
      ['port.onmessage = (event) => run(event);', 1],
      ["this.#channel.addEventListener('message', this.#onMessage);", 1],
      ['ownTarget(port).onmessage = (event) => run(event);', 0],
      ["for (const channel of all) ownTarget(channel).addEventListener('message', hear);", 0],
      ['ownTarget(this.#channel).onmessage = hear;', 0],
      ['ownTarget(one); two.onmessage = hear;', 1],
      ['port.onmessage = null;', 0],
      ['// port.onmessage = hear;', 0],
    ] as const)
      expect({ code, count: unmarked(code) }).toEqual({ code, count });
  });

  it('refuses a new one and a stale entry', () => {
    const allowed = [['a.ts', 1, 'why']] as const;
    expect(check(new Map([['a.ts', 1]]), allowed)).toEqual([]);
    expect(check(new Map([['a.ts', 2]]), allowed)).toHaveLength(1);
    expect(check(new Map(), allowed)).toHaveLength(1);
  });

  it('the tree has none unlisted', () => {
    expect(check(scan(fileURLToPath(new URL('../..', import.meta.url))))).toEqual([]);
  });
});
