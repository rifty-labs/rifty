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
  'relay.cjs':
    'require("node:child_process").spawn(process.execPath, ["child.cjs"], { stdio: "inherit" });',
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
    } else spawn(process.execPath, [process.argv[2]], { stdio: 'inherit' }).on('close', rest);`,
  'input.txt': 'abcdef',
};
const LINES = [
  'printf abcdef | node parent.cjs child.cjs',
  'printf abcdef | node parent.cjs relay.cjs',
  'printf abcdef | node parent.cjs sync',
  "printf abcdef | sh -c 'node child.cjs; cat'",
  "sh -c 'node child.cjs; cat' < input.txt",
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
    for (const line of LINES) {
      const out = execFileSync('sh', ['-c', line], { cwd: dir, env, encoding: 'utf8' });
      expect(out, line).toContain('child [1,0,1] a\n');
      expect.soft(await execLine(page, line), line).toEqual({ exit: 0, out });
    }
  } finally {
    await closeOwner(page);
    rmSync(dir, { recursive: true });
  }
});
