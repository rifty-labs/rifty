import { afterEach, expect, it } from 'vitest';
import '../index.ts';
import '../../module-loader/loader.ts';
import { activeRefs } from '../../internal/event-loop-keepalive.ts';
import { spawn } from '../child_process.ts';
import { resetSyncMirror } from '../fs-sync-mirror.ts';
import { mkdirSync, writeFileSync } from '../fs.ts';

afterEach(() => resetSyncMirror());

it('a subscription holds the child of this realm that made it, till it ends it', async () => {
  mkdirSync('/w');
  writeFileSync(
    '/child.js',
    `const watcher = require('module').createRequire('/child.js')('@parcel/watcher-rifty-wasm32');
    const told = (error, [{ type, path }]) => {
      console.log(type, path);
      watcher.unsubscribe('/w', told, {});
    };
    watcher.subscribe('/w', told, {}).then(() => console.log('subscribed'));`,
  );
  const refs = activeRefs();
  const child = spawn('node', ['/child.js']);
  let out = '';
  child.stdout.on('data', (chunk) => {
    if (out === '') writeFileSync('/w/new', '');
    out += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    out += String(chunk);
  });
  const code = await new Promise((resolve) => child.on('close', resolve));
  expect([code, out]).toEqual([0, 'subscribed\ncreate /w/new\n']);
  expect(activeRefs()).toBe(refs);
});
