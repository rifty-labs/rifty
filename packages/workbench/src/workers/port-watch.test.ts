import { describe, expect, it } from 'vitest';
import { watchOpenPorts, watchPorts } from './port-watch.ts';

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

describe('watchPorts', () => {
  it('posts the full set at start and with each change, until it is told to stop', () => {
    const { listPorts, subscribe, listen, close } = fakeRegistry([3000]);
    const posts: number[][] = [];
    const unsubscribe = watchPorts({ listPorts, subscribe, post: (ports) => posts.push(ports) });
    listen(3001);
    close(3001);
    close(3000);
    unsubscribe();
    listen(4000);
    expect(posts).toEqual([[3000], [3000, 3001], [3000], []]);
  });
});

describe('watchOpenPorts', () => {
  it('tells a changed set once per turn, a port closed as it opened never', async () => {
    const { listPorts, subscribe, listen, close } = fakeRegistry();
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    const posts: (readonly number[])[] = [];
    watchOpenPorts({ listPorts, subscribe, post: (ports) => posts.push(ports) });
    listen(3000);
    close(3000);
    await turn();
    expect(posts).toEqual([]);
    listen(3000);
    listen(3001);
    await turn();
    close(3000);
    close(3001);
    await turn();
    expect(posts).toEqual([[3000, 3001], []]);
  });
});
