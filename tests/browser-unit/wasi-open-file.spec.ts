import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { WASI_POLL_JS } from '../../tools/node-parity-runner/cases/wasi/poll-guest.ts';
import { build, publish } from '../integration/fixtures/wasi-publish.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';

// The child holds the WASI descriptors. The owner's OPFS store must persist only the named files.
const write = `${WASI_POLL_JS}
const fs = require('node:fs');
const check = rc => { if (rc) throw Error('WASI errno ' + rc); };
function open(path) {
  check(calls.path_open(3,0,...name(path),0,102n | (7n << 21n),0n,1,0));
  return view.getUint32(0,true);
}
fs.writeFileSync('log','old');
const a = open('log'), b = open('log');
fs.renameSync('log','rotated');
fs.writeFileSync('log','replacement');
fs.writeFileSync('temp','new');
const removed = open('temp');
fs.unlinkSync('temp');
bytes.set([65,66,67],200);
for (let i=0; i<2; i++) {
  view.setUint32(8+i*8,200+i,true);
  view.setUint32(12+i*8,2,true);
}
for (const fd of [a,b,removed]) check(calls.fd_write(fd,8,2,32));
check(calls.fd_close(a));
check(calls.fd_filestat_set_size(b,8n));
check(calls.fd_close(b));
check(calls.fd_filestat_get(removed,64));
view.setUint32(8,256,true);
view.setUint32(12,32,true);
check(calls.fd_pread(removed,8,1,0n,32));
console.log(Number(view.getBigUint64(88,true)),new TextDecoder().decode(bytes.slice(256,256+view.getUint32(32,true))));
check(calls.fd_close(removed));
console.log(fs.existsSync('temp'),fs.readFileSync('rotated','utf8'));
`;
const read = `const fs = require('node:fs');
console.log(fs.existsSync('temp'),fs.readFileSync('rotated','utf8'),fs.readFileSync('log','utf8'));`;

test('WASI writes through rename and unlink survive an OPFS flush and remount as on Node', async ({
  page,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'wasi-open-'));
  const boot = {
    workspaceId: 'bu-wasi-open',
    template: 'hidden-empty',
    persistence: 'required',
  } as const;
  try {
    await gotoHarness(page);
    for (const program of [write, read]) {
      const out = execFileSync(process.execPath, ['-e', program], { cwd, encoding: 'utf8' });
      await bootOwner(page, boot);
      try {
        await writeOwnerFile(page, '/scratch/test.cjs', program);
        expect(await execLine(page, 'node test.cjs')).toEqual({ exit: 0, out });
        await flushOwnerDurable(page);
      } finally {
        await closeOwner(page);
      }
      await page.reload();
    }
  } finally {
    rmSync(cwd, { recursive: true });
  }
});

test('a second process publishes a WASI output and reuses its staging path across OPFS remount', async ({
  page,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), 'wasi-publish-'));
  const boot = {
    workspaceId: 'bu-wasi-publish',
    template: 'hidden-empty',
    persistence: 'required',
  } as const;
  try {
    writeFileSync(join(cwd, 'publish.cjs'), publish);
    const out = execFileSync(process.execPath, ['-e', build], { cwd, encoding: 'utf8' });
    await gotoHarness(page);
    await bootOwner(page, boot);
    try {
      await writeOwnerFile(page, '/scratch/build.cjs', build);
      await writeOwnerFile(page, '/scratch/publish.cjs', publish);
      expect(await execLine(page, 'node build.cjs')).toEqual({ exit: 0, out });
      await flushOwnerDurable(page);
    } finally {
      await closeOwner(page);
    }
    await page.reload();
    await bootOwner(page, boot);
    try {
      for (const name of ['bundle', 'bundle.tmp']) {
        const text = readFileSync(join(cwd, name), 'utf8');
        expect(await readOwnerFile(page, `/scratch/${name}`)).toEqual({
          ok: true,
          text,
          error: '',
        });
      }
    } finally {
      await closeOwner(page);
    }
  } finally {
    rmSync(cwd, { recursive: true });
  }
});
