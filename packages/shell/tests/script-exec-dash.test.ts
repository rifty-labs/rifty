import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { shProcess } from './_sh-handoff.ts';

/**
 * What a sh file's `exec` and a plain command reach and what the program sees, by spelling: each
 * target through each `PATH`, from a cwd and from a link to one, live dash beside rifty.
 */

/** This Node, first on `PATH`; rifty's machine keeps it at `/usr/bin/node`. */
const NODE_DIR = mkdtempSync(join(tmpdir(), 'rifty-sh-node-'));
symlinkSync(process.execPath, join(NODE_DIR, 'node'));
const root = mkdtempSync(join(tmpdir(), 'rifty-sh-gen-'));
afterAll(() => {
  for (const dir of [NODE_DIR, root]) rmSync(dir, { recursive: true, force: true });
});

const CHILD =
  "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify([process.argv.slice(2),i]));process.exitCode=7})";
const FILES: Readonly<Record<string, [string, number]>> = {
  tool: ['#!/bin/sh\necho "tool:$0:$#:$1"', 0o755],
  'bin/tool': ['#!/bin/sh\necho "bin:$0:$#:$1"', 0o755],
  'sub/tool2': ['#!/bin/sh\necho "tool2:$0:$#:$1"', 0o755],
  'sub/inner/.keep': ['', 0o644],
  bad: ['#!/no/such/interpreter\n', 0o755],
  't.cjs': [CHILD, 0o644],
  // Interpreter chains: what the interpreter gets in the file's place.
  interp: ['#!/bin/sh\necho "interp:$0:$#:$1:$2"', 0o755],
  chain: ['#!/usr/bin/env {cwd}/interp\n', 0o755],
  envrel: ['#!/usr/bin/env ./deep/../tool2\n', 0o755],
  main: ['#!/usr/bin/env -S node t.cjs\n', 0o755],
};
const LINKS: Readonly<Record<string, string>> = {
  link: 'tool',
  dangling: 'absent',
  deep: 'sub/inner',
  chainlink: 'chain',
  mainlink: 'main',
  lbin: 'sub',
  'bin2/runsh': '/bin/sh',
  'bin2/chainsh': 'runsh',
};

const base = join(root, 'w');
const fs = new MemoryFsSync();
const view = linkView(fs);
for (const [file, [text, mode]] of Object.entries(FILES)) {
  mkdirSync(dirname(join(base, file)), { recursive: true });
  fs.mkdirSync(dirname(join(base, file)), { recursive: true });
  const own = text.replaceAll('{cwd}', base);
  writeFileSync(join(base, file), own, { mode });
  fs.writeFileSync(join(base, file), new TextEncoder().encode(own), mode);
}
for (const [link, target] of Object.entries(LINKS)) {
  mkdirSync(dirname(join(base, link)), { recursive: true });
  fs.mkdirSync(dirname(join(base, link)), { recursive: true });
  symlinkSync(target, join(base, link));
  view.symlinkSync(target, join(base, link));
}

const TARGETS = [
  ...['./absent', './sub', './sub/', './bad', './tool z', '"$PWD/tool"', '/bin/sh ./tool q'],
  ...['./tool/', './link q', './dangling', './/sub/../tool r', './sub/./tool2 s', 'sub/tool2'],
  ...['/bin//sh ./tool', '/usr/bin/../bin/sh ./tool', 'node t.cjs a', 'exit', 'tool2 a', 'sub'],
  // Each component as execve walks it: `deep/..` is `sub`, a file or missing dir stops the walk.
  ...['./deep/../tool2 t', '/bin/sh ./deep/../tool2 u', './missing/../tool', './tool/.'],
  ...['/bin/sh/ ./tool', './deep/./tool2/', '"$PWD/deep/../tool2" w', 'tool z', 'bad'],
  ...['./chain c', 'chain c', './chainlink c', '"$PWD/chain" c', './envrel', 'envrel e'],
  ...['./main m', 'main m', './mainlink m', 'runsh ./tool r', 'chainsh ./tool s'],
  ...['../tool2 b', '../../tool d', '../../chain c', 'node ../../t.cjs n', '../inner/../tool2 f'],
];
const PATHS = ['', '.', 'sub', 'bin2', 'lbin', '..', '../..', 'deep/..', 'lbin/../bin2', 'bin/'];

describe.runIf(process.platform === 'linux')('what a command of a sh file reaches', () => {
  describe.each(['', 'exec '])('%s', (exec) => {
    describe.each(['', 'deep'])('from "%s"', (from) => {
      it.each(TARGETS)('%s', async (target) => {
        // Two of the `PATH`s each, another pair per target.
        const nth = TARGETS.indexOf(target) * 2 + (from ? 1 : 0) + (exec ? 5 : 0);
        for (const dir of [PATHS[nth % PATHS.length]!, PATHS[(nth + 1) % PATHS.length]!]) {
          const cwd = join(base, from);
          const text = `#!/bin/sh\n${dir === '' ? '' : `PATH=${dir}:$PATH; `}${exec}${target}\necho "st $?"\n`;
          const env = { PATH: `${NODE_DIR}:/usr/bin:/bin`, PWD: cwd };
          const name = `z${nth}.sh`;
          writeFileSync(join(cwd, name), text);
          view.writeFileSync(join(cwd, name), new TextEncoder().encode(text), 0o644);
          const input = 'in\nput\n';
          const theirs = spawnSync('/bin/dash', [`./${name}`], { cwd, env, input });
          const [out, err] = [theirs.stdout, theirs.stderr].map((each) =>
            each.toString().replaceAll(`${NODE_DIR}/`, '/usr/bin/'),
          );
          const ours = await shProcess(fs, [`./${name}`], { cwd, env, input });
          expect(ours, text).toEqual([theirs.status, out, err]);
        }
      });
    });
  });
});
