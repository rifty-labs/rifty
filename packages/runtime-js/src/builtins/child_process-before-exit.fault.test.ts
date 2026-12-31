import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { readFileSync, writeFileSync } from './fs.ts';

afterEach(() => resetSyncMirror());

const closed = (child: ReturnType<typeof spawn>) =>
  new Promise<{ out: string; status: unknown[] }>((resolve) => {
    let out = '';
    child.stdout?.on('data', (chunk) => {
      out += chunk;
    });
    child.on('close', (...status) => resolve({ out, status }));
  });

it('a kill during the work a beforeExit listener started ends the child: no beforeExit, no exit after it', async () => {
  const refs = activeRefs();
  writeFileSync(
    '/leaf.js',
    `
    let n = 0;
    process.on('exit', () => console.log('exit'));
    process.on('beforeExit', () => {
      console.log('beforeExit', ++n);
      setTimeout(() => console.log('late'), 60_000);
    });
  `,
  );
  const child = spawn('node', ['/leaf.js']);
  child.stdout?.once('data', () => child.kill());
  expect(await closed(child)).toEqual({ out: 'beforeExit 1\n', status: [null, 'SIGTERM'] });
  expect(activeRefs()).toBe(refs);
});

it('a kill ends a child whose beforeExit listener throws a handled error for ever', async () => {
  writeFileSync(
    '/leaf.js',
    `
    let n = 0;
    process.on('uncaughtException', () => {});
    process.on('beforeExit', () => {
      if (++n === 1) console.log('beforeExit');
      if (n === 5000) process.exit(9); // no turn of the parent's in between: do not hang the run
      throw new Error('again');
    });
  `,
  );
  const child = spawn('node', ['/leaf.js']);
  child.stdout?.once('data', () => setTimeout(() => child.kill(), 1));
  expect(await closed(child)).toEqual({ out: 'beforeExit\n', status: [null, 'SIGTERM'] });
});

it('sibling children drain apart: each hears its own beforeExit, its awaits stay its own', async () => {
  writeFileSync(
    '/leaf.js',
    `
    const fs = require('fs');
    const [name, wait] = process.argv.slice(2);
    let n = 0;
    process.on('exit', (code) => console.log(name, 'exit', code));
    process.on('beforeExit', async (code) => {
      console.log(name, 'beforeExit', code, ++n);
      if (n > 1) return;
      await new Promise((r) => setTimeout(r, Number(wait)));
      fs.writeFileSync('/' + name + '.json', name);
      process.exitCode = name === 'a' ? 3 : 4;
    });
  `,
  );
  const runs = [
    closed(spawn('node', ['/leaf.js', 'a', '40'])),
    closed(spawn('node', ['/leaf.js', 'b', '1'])),
  ];
  expect(await Promise.all(runs)).toEqual([
    { out: 'a beforeExit 0 1\na beforeExit 3 2\na exit 3\n', status: [3, null] },
    { out: 'b beforeExit 0 1\nb beforeExit 4 2\nb exit 4\n', status: [4, null] },
  ]);
  expect([readFileSync('/a.json', 'utf8'), readFileSync('/b.json', 'utf8')]).toEqual(['a', 'b']);
});
