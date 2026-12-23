// Records what GNU find (and rm) leaves of the tree after each argument list of `removals.mjs`. The
// tree is also built in reverse order: nothing recorded depends on the order of a directory.
// On Linux, `BIN` as for capture.mjs: `BIN=… node capture-removals.mjs > removals.json`, then `biome format`.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { entries, lists } from './removals.mjs';

const FIND = process.env.FIND ?? '/usr/bin/find';

const plant = (top, reverse) => {
  const at = (name) => join(top, name);
  const now = Date.now();
  const all = Object.entries(entries);
  if (reverse) all.reverse();
  for (const [name, [what]] of all) {
    fs.mkdirSync(what === null ? at(name) : dirname(at(name)), { recursive: true });
    if (typeof what === 'number') fs.writeFileSync(at(name), 'x'.repeat(what));
    if (typeof what === 'string') fs.symlinkSync(what, at(name));
  }
  for (const [name, [, age]] of all)
    fs.lutimesSync(at(name), (now - age) / 1000, (now - age) / 1000);
};
const names = Object.keys(entries);
const exists = (path) => fs.lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const env = { LC_ALL: 'C.UTF-8', PATH: process.env.BIN };
const base = fs.mkdtempSync(join(tmpdir(), 'find-rm-'));
let made = 0;
/** What `find` removed, and its status. */
const removed = async (list, reverse) => {
  const top = join(base, String(made++));
  plant(top, reverse);
  const run = spawn(FIND, list.split(' '), { cwd: top, env, argv0: 'find', stdio: 'ignore' });
  const [status] = await once(run, 'close');
  const gone = names.filter((name) => !exists(join(top, name)));
  fs.rmSync(top, { recursive: true });
  return JSON.stringify([status, gone]);
};
try {
  const version = spawnSync(FIND, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
  if (!version.includes('GNU findutils')) throw new Error(version);
  const found = new Array(lists.length);
  let next = 0;
  const lane = async () => {
    for (let i = next++; i < lists.length; i = next++) {
      found[i] = await removed(lists[i], false);
      if (found[i] !== (await removed(lists[i], true)))
        throw new Error(`depends on the order: ${lists[i]}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  const outcomes = [...new Set(found)];
  process.stdout.write(
    `{\n"recorded": ${JSON.stringify(version)},\n"outcomes": [${outcomes.join(',\n')}],\n` +
      `"rows": [${found.map((outcome) => outcomes.indexOf(outcome)).join(', ')}]\n}\n`,
  );
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
