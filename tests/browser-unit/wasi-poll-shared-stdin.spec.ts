import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { WASI_POLL_JS } from '../../tools/node-parity-runner/cases/wasi/poll-guest.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// fd 0 is one descriptor for a process and the children it starts on it. A child whose `node:wasi`
// guest polls it, reads one byte and polls again leaves the rest to whoever reads next. The parity
// runner starts no child of a child, so the oracle is the host's Node 24.16.0 on the same lines.
const FILES: Readonly<Record<string, string>> = {
  'child.cjs': `${WASI_POLL_JS}
    const fs = require('node:fs');
    const found = poll([{ read: 0 }]);
    const b = Buffer.alloc(1);
    fs.readSync(0, b);
    fs.writeSync(1, 'child ' + JSON.stringify(found[1].slice(0, 3)) + ' ' + b + '\\n');
    poll([{ read: 0 }]);`,
  'ready.txt': 'abcdef',
  'relay.cjs':
    'require("node:child_process").spawn(process.execPath, ["child.cjs"], { stdio: "inherit" });',
  // Each event as [userdata, errno, type, flags]: stdin beside stdout, then stdin alone, twice.
  'ready.cjs': `${WASI_POLL_JS}
    const seen = (...on) => JSON.stringify(poll(on).map((x) => x.filter?.((_, i) => i !== 3) ?? x));
    const first = seen({ read: 0 }, { write: 1 });
    process.stdout.write([first, seen({ read: 0 }), readStdin(), seen({ read: 0 })].join('\\n') + '\\n');`,
  // A shell started by child_process hands its own stdin on: a pipe here, its parent's in `parent.cjs`.
  'shell.cjs': `
    const { spawn } = require('node:child_process');
    spawn('sh', ['-c', 'node ready.cjs'], { stdio: ['pipe', 'inherit', 'inherit'] })
      .stdin.end(process.argv[2]);`,
  // Its parent waits for it without a turn of its loop: a poll and every call after it still answer.
  'blocked.cjs': `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    fs.rmSync('done', { force: true });
    const child = spawn(process.execPath, ['held.cjs', process.argv[2]], { stdio: [process.argv[2], 'inherit', 'inherit'] });
    if (process.argv[3]) child.stdin.end(process.argv[3]);
    const until = Date.now() + 20000;
    while (!fs.existsSync('done') && Date.now() < until);
    fs.writeSync(1, 'held ' + fs.readFileSync('done', 'utf8') + '\\n');`,
  'held.cjs': `${WASI_POLL_JS}
    const fs = require('node:fs');
    poll([{ clock: 1, ms: 300 }]);
    const row = [poll([{ read: 0 }, { clock: 1, ms: 200 }])];
    // A read of its parent's own fd 0 is its parent's to answer (compat: Polling stdin).
    if (process.argv[2] !== 'inherit') row.push(readStdin());
    fs.writeFileSync('part', JSON.stringify(row));
    fs.renameSync('part', 'done');`,
  'parent.cjs': `
    const { spawn, spawnSync } = require('node:child_process');
    const fs = require('node:fs');
    const rest = () => {
      const b = Buffer.alloc(64);
      fs.writeSync(1, 'parent ' + b.toString('utf8', 0, fs.readSync(0, b)) + '\\n');
    };
    if (process.argv[2] === 'sync') {
      spawnSync(process.execPath, ['child.cjs'], { stdio: 'inherit' });
      rest();
    } else if (process.argv[2] === 'sh') {
      spawn('sh', ['-c', 'node child.cjs'], { stdio: 'inherit' }).on('close', rest);
    } else spawn(process.execPath, [process.argv[2]], { stdio: 'inherit' }).on('close', rest);`,
};
const LINES = [
  'printf abcdef | node parent.cjs child.cjs',
  'printf abcdef | node parent.cjs relay.cjs',
  'printf abcdef | node parent.cjs sync',
  'printf abcdef | node parent.cjs sh',
  "printf abcdef | sh -c 'node child.cjs; cat'",
];
const BLOCKED = [
  'node blocked.cjs pipe abcdef | cat',
  'node blocked.cjs pipe | cat',
  'node blocked.cjs ignore | cat',
  'sleep 5 | node blocked.cjs inherit | cat',
];
/** What a poll says of each kind of stdin: a pipe, a file and `/dev/null` (epoll refuses them). */
const READY = [
  'printf abcdef | node ready.cjs',
  'printf "" | node ready.cjs',
  'node shell.cjs abcdef',
  'node shell.cjs ""',
  'node ready.cjs < ready.txt | cat',
  "sh -c 'node ready.cjs' < ready.txt | cat",
  'node ready.cjs < /dev/null | cat',
];

test('a wasi poll of a shared stdin leaves what it did not read, as Node', async ({ page }) => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'wasi-poll-'));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'wasi-poll-shared-stdin',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    for (const [name, text] of Object.entries(FILES)) {
      writeFileSync(join(dir, name), text);
      await writeOwnerFile(page, `/scratch/${name}`, text);
    }
    const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
    for (const line of [...LINES, ...READY, ...BLOCKED]) {
      const out = execFileSync('sh', ['-c', line], { cwd: dir, env, encoding: 'utf8' });
      if (BLOCKED.includes(line)) expect(out, line).toMatch(/^held \[/u);
      else expect(out, line).toMatch(READY.includes(line) ? /^\[/u : /^child \[1,0,1\] a\n/u);
      expect.soft(await execLine(page, line), line).toEqual({ exit: 0, out });
    }
  } finally {
    await closeOwner(page);
    rmSync(dir, { recursive: true });
  }
});
