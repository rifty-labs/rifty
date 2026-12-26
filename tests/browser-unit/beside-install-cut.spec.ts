import { type Page, expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';
import { PLACING, publishMany } from './fixtures/beside-install.ts';

// Fault classes: torn-state × crash-between-steps, storage (docs/process/rules/fault-classes.md).
// What other programs write while npm writes the tree waits with it for the disk.

/** Placing takes many times what the `fsync` in it does. */
const COUNT = 40_000;
const LAST = `node_modules/many/f${COUNT - 1}.js`;
const once = (then: string) => `
const fs = require('fs'), cp = require('child_process');
const look = () => {
  if (!fs.existsSync('node_modules/many/f0.js')) return setTimeout(look, 1);
  ${then}
};
`;
const PROGRAMS = {
  'package.json': PLACING['package.json'],
  'closed.cjs': `${once(`
  const file = fs.openSync('synced.txt', 'w');
  // Not in one piece here: this source is on the disk too.
  fs.writeSync(file, ['synced', 'beside', 'npm'].join(' '));
  fs.fsyncSync(file);
  fs.closeSync(file);
  fs.writeFileSync('told.txt', fs.existsSync('${LAST}') ? 'whole' : 'part');
`)}
cp.exec('npm install');
look();
`,
  'killed.cjs': `${once(`npm.kill('SIGKILL');`)}
const npm = cp.spawn('npm', ['install'], { stdio: 'ignore' });
npm.on('exit', (code, signal) => {
  console.log([String(code), signal, fs.existsSync('${LAST}')].join(' '));
  // Not in one piece here: this source is on the disk too.
  fs.writeFileSync('after.txt', ['written', 'after', 'npm', 'died'].join(' '));
});
look();
`,
};

const boot = (workspaceId: string) => ({
  ...{ workspaceId, template: 'hidden-empty' as const, persistence: 'required' as const },
  registryOrigin: new URL(registryUpstream({})).origin,
});

async function open(page: Page, workspaceId: string): Promise<void> {
  await publishMany(page, COUNT);
  await gotoHarness(page);
  await bootOwner(page, boot(workspaceId));
  for (const [name, text] of Object.entries(PROGRAMS))
    await writeOwnerFile(page, `/scratch/${name}`, text);
}

/** As a crash: nothing is closed or flushed. Then what the next tab finds. */
async function reopen(page: Page, workspaceId: string): Promise<Page> {
  const context = page.context();
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await gotoHarness(next);
  await bootOwner(next, boot(workspaceId));
  return next;
}

async function installsWhole(page: Page): Promise<void> {
  const text = async (path: string) => (await readOwnerFile(page, path)).text;
  for (const [name, written] of Object.entries(PROGRAMS))
    expect(await text(`/scratch/${name}`)).toBe(written);
  const { exit, out } = await execLine(page, 'npm install');
  expect(exit, out).toBe(0);
  expect(await text(`/scratch/${LAST}`)).toBe(`module.exports = ${COUNT - 1};`);
}

/** Whether some file of the origin's storage holds `text`: no question to the owner, so no flush. */
const onDisk = (page: Page, text: string) =>
  page.evaluate(async (wanted) => {
    const walk = async (dir: FileSystemDirectoryHandle): Promise<boolean> => {
      for await (const entry of dir.values()) {
        if (entry.kind === 'directory') {
          if (await walk(entry as FileSystemDirectoryHandle)) return true;
          continue;
        }
        const file = await (entry as FileSystemFileHandle).getFile().catch(() => null);
        if (file && (await file.text().catch(() => '')).includes(wanted)) return true;
      }
      return false;
    };
    return walk(await navigator.storage.getDirectory());
  }, text);

test('the tab closed while npm writes the tree: what was synced is there, the tree is made anew', async ({
  page,
}) => {
  await open(page, 'cut-tab');
  void execLine(page, 'node closed.cjs').catch(() => {});
  const placed = async () => (await readOwnerFile(page, '/scratch/told.txt')).text;
  await expect.poll(placed, { intervals: [20], timeout: 60_000 }).not.toBe('');
  expect(await placed()).toBe('part');
  // fsync answers at once (ADR-0682): its batch goes at the spacing, the install's hold notwithstanding —
  // on the disk while npm still places, with the tree placed so far (as a barrier would save it).
  await expect
    .poll(() => onDisk(page, 'synced beside npm'), { intervals: [20], timeout: 30_000 })
    .toBe(true);
  expect((await readOwnerFile(page, `/scratch/${LAST}`)).text).toBe('');
  expect(await onDisk(page, 'module.exports = 0;')).toBe(true); // f0.js, placed before the fsync
  const next = await reopen(page, 'cut-tab');
  expect((await readOwnerFile(next, '/scratch/synced.txt')).text).toBe('synced beside npm');
  await installsWhole(next);
  await closeOwner(next);
});

test('npm killed while it writes the tree: later writes reach the disk by themselves', async ({
  page,
}) => {
  await open(page, 'cut-npm');
  const { exit, out } = await execLine(page, 'node killed.cjs');
  expect(out).toBe('null SIGKILL false\n');
  expect(exit).toBe(0);
  await expect.poll(() => onDisk(page, 'written after npm died'), { timeout: 30_000 }).toBe(true);
  const next = await reopen(page, 'cut-npm');
  expect((await readOwnerFile(next, '/scratch/after.txt')).text).toBe('written after npm died');
  await installsWhole(next);
  await closeOwner(next);
});
