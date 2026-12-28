import { describe, expect, it } from 'vitest';
import { watchPorts } from './port-watch.ts';

function fakeRegistry(initial: number[] = []) {
  const ports = new Set<number>(initial);
  const listeners = new Set<() => void>();
  return {
    listPorts: () => [...ports].sort((a, b) => a - b),
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    listen(port: number) {
      ports.add(port);
      for (const cb of [...listeners]) cb();
    },
    close(port: number) {
      ports.delete(port);
      for (const cb of [...listeners]) cb();
    },
  };
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

function watched(initial: number[] = []) {
  const registry = fakeRegistry(initial);
  const posts: (readonly number[])[] = [];
  const stop = watchPorts({ ...registry, post: (ports) => posts.push(ports) });
  return { ...registry, posts, stop };
}

describe('watchPorts', () => {
  it('tells the ports open before the watch began', async () => {
    const { posts } = watched([3000]);
    await turn();
    expect(posts).toEqual([[3000]]);
  });

  it('tells that a port open before the watch is closed as it begins', async () => {
    const { close, posts } = watched([3000]);
    close(3000);
    await turn();
    expect(posts).toEqual([[]]);
  });

  it('tells a changed set once per turn, a port closed as it opened never', async () => {
    const { listen, close, posts } = watched([5173]);
    await turn();
    listen(3000);
    close(3000);
    await turn();
    expect(posts).toEqual([[5173]]);
    listen(3000);
    listen(3001);
    await turn();
    close(3000);
    close(3001);
    await turn();
    expect(posts).toEqual([[5173], [3000, 3001, 5173], [5173]]);
  });

  it('tells nothing once stopped, a change of the same turn neither', async () => {
    const { listen, posts, stop } = watched();
    await turn();
    listen(3000);
    stop();
    listen(3001);
    await turn();
    expect(posts).toEqual([[]]);
  });
});
