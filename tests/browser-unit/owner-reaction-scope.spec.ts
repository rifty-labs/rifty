import { type Page, expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';
import { installOwnerFrameTap } from './owner-reaction-scope-tap.ts';

// A guest write burst reaches the owner's page reactions (Project VFS state frame,
// SCM refresh) only when it can change what that reaction reads. Counted at the
// page boundary: 100 guest writes per row.
const N = 100;
const STATE = 'workbench:project-vfs-state';
const HEALTH = 'workbench:playground-session-tools-operational-health';
const SCM = 'workbench:playground-session-tools-scm-snapshot';
const ROOT = '/scratch';

const SCRIPT = `const fs = require('fs');
const [dir, n, mode] = process.argv.slice(2);
if (mode === 'setup') fs.mkdirSync(dir, { recursive: true });
else if (mode === 'same') for (let i = 0; i < +n; i++) fs.writeFileSync(dir, 'v' + i);
else for (let i = 0; i < +n; i++) fs.writeFileSync(dir + '/f' + i + '.txt', 'x' + i);
if (mode === 'then') fs.writeFileSync('after.txt', 'after');
`;

interface Burst {
  readonly publications: number;
  readonly scmRefreshes: number;
  readonly scmSnapshots: number;
  /** The last published frame differs from the pre-burst one (revisions excluded). */
  readonly frameChanged: boolean;
  /** The page's SCM answer after automatic refresh equals an explicit refresh. */
  readonly scmFinalIsTruth: boolean;
  /** The page's Files mirror equals the owner's tree read by the guest. */
  readonly filesFinalIsTruth: boolean;
  readonly scmChanges: { readonly before: number; readonly after: number };
}

type Fixture = {
  currentProject(): {
    files: {
      snapshot(): { entries: readonly { path: string; kind: string }[] };
      writeFile(
        path: string,
        data: Uint8Array,
        options: { expectedVersion: string | null },
      ): Promise<unknown>;
      readFile(path: string): Promise<{ version: string; bytes: Uint8Array }>;
      remove(path: string, options: { expectedVersion: string }): Promise<void>;
    };
  };
  currentSessionTools(): {
    scm: {
      snapshot(): { changes: readonly unknown[] };
      refresh(): Promise<{ changes: readonly unknown[] }>;
      stage(path: string): Promise<void>;
      commit(message: string): Promise<string>;
    };
    awaitDurability(): Promise<void>;
  };
};

/** One named page-side operation on the sealed fixture (no code crosses the boundary). */
async function op<T>(page: Page, name: string, input: Record<string, string> = {}): Promise<T> {
  return page.evaluate(
    async ({ fixtureUrl, name, input }) => {
      const f = (await import(/* @vite-ignore */ fixtureUrl)) as Fixture;
      const files = () => f.currentProject().files;
      const tools = () => f.currentSessionTools();
      const versionOf = async (path: string): Promise<string | null> => {
        try {
          return (await files().readFile(path)).version;
        } catch {
          return null;
        }
      };
      switch (name) {
        case 'settle':
          await tools().awaitDurability();
          await tools().awaitDurability();
          return null;
        case 'scm-changes':
          return tools().scm.snapshot().changes.length;
        case 'scm-final': {
          const automatic = JSON.stringify(tools().scm.snapshot());
          const explicit = await tools().scm.refresh();
          return { same: automatic === JSON.stringify(explicit), after: explicit.changes.length };
        }
        case 'mirror':
          return files()
            .snapshot()
            .entries.map((entry) => (entry.kind === 'dir' ? `${entry.path}/` : entry.path))
            .sort();
        case 'write':
          await files().writeFile(input.path as string, new TextEncoder().encode(input.text), {
            expectedVersion: await versionOf(input.path as string),
          });
          return null;
        case 'remove':
          await files().remove(input.path as string, {
            expectedVersion: (await versionOf(input.path as string)) as string,
          });
          return null;
        case 'commit':
          for (const path of (input.paths as string).split(',')) await tools().scm.stage(path);
          await tools().scm.commit('track');
          return null;
        default:
          throw new Error(`unknown op ${name}`);
      }
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, name, input },
  ) as Promise<T>;
}

async function settleReactions(page: Page): Promise<void> {
  // Two tail-serialized owner operations: the first joins publication of every
  // applied revision (queuing any refresh), the second runs after that refresh.
  await op(page, 'settle');
}

async function guestTree(page: Page): Promise<string[]> {
  const line = `node -e "const fs=require('fs');const out=[];const skip=new Set(['node_modules','.git','dist']);const w=(d,r)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=r+'/'+e.name;if(e.isDirectory()){if(skip.has(e.name))continue;out.push(p+'/');w(d+'/'+e.name,p);}else out.push(p);}};w('.','');console.log('@@T'+JSON.stringify(out.sort())+'T@@')"`;
  const result = await execLine(page, line);
  const match = /@@T(.*?)T@@/su.exec(result.out);
  if (match === null) throw new Error(`guest tree listing failed: ${result.out}`);
  return JSON.parse((match[1] as string).replace(/\s+/g, '')) as string[];
}

type Mode = 'files' | 'same' | 'then';

async function burst(page: Page, target: string, mode: Mode): Promise<Burst> {
  const before = await page.evaluate(() => {
    const tap = window.__ownerFrames;
    if (tap === undefined) throw new Error('owner frame tap missing');
    const digest = tap.lastStateDigest;
    tap.mark();
    return digest;
  });
  const scmBefore = await op<number>(page, 'scm-changes');
  const run = await execLine(page, `node rs.cjs ${target} ${N} ${mode}`);
  expect(run.exit, run.out).toBe(0);
  await settleReactions(page);
  const seen = await page.evaluate(() => {
    const tap = window.__ownerFrames as NonNullable<typeof window.__ownerFrames>;
    return { counts: { ...tap.counts }, last: tap.lastStateDigest };
  });
  const scm = await op<{ same: boolean; after: number }>(page, 'scm-final');
  const mirror = await op<string[]>(page, 'mirror');
  const tree = await guestTree(page);
  return {
    publications: seen.counts[STATE] ?? 0,
    scmRefreshes: seen.counts[HEALTH] ?? 0,
    scmSnapshots: seen.counts[SCM] ?? 0,
    frameChanged: seen.last !== before,
    scmFinalIsTruth: scm.same,
    filesFinalIsTruth: JSON.stringify(mirror) === JSON.stringify(tree),
    scmChanges: { before: scmBefore, after: scm.after },
  };
}

async function writeProject(page: Page, path: string, text: string): Promise<void> {
  await op(page, 'write', { path, text });
}

test('guest writes reach only the owner reactions that read them', async ({ page }) => {
  test.setTimeout(600_000);
  await page.addInitScript(installOwnerFrameTap);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-owner-reaction-scope',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const where = await execLine(
    page,
    `node -e "console.log(process.cwd(), process.env.HOME, require('fs').existsSync('.gitignore'))"`,
  );
  console.log(`[reaction-scope] cwd HOME .gitignore: ${where.out.trim()}`);
  await writeProject(page, '/rs.cjs', SCRIPT);
  await writeProject(page, '/tracked.txt', 'v\n');
  await op(page, 'commit', { paths: '/rs.cjs,/tracked.txt' });

  const rows: Record<string, Burst> = {};
  const measure = async (name: string, target: string, mode: Mode = 'files') => {
    if (mode !== 'same')
      expect((await execLine(page, `node rs.cjs ${target} 0 setup`)).exit).toBe(0);
    await settleReactions(page);
    rows[name] = await burst(page, target, mode);
    console.log(`[reaction-scope] ${name} ${JSON.stringify(rows[name])}`);
  };

  await measure('tmp', '/tmp/rs');
  await measure('home-npm', '/home/rifty/.npm/rs');
  // Fault rows: a project write right behind an unpublished burst; a write
  // reaching the project through a guest link from /tmp.
  await measure('tmp-then-project', '/tmp/rs-then', 'then');
  const link = await execLine(
    page,
    `node -e "require('fs').mkdirSync('linked');require('fs').symlinkSync('/home/project/linked','/tmp/rs-link')"`,
  );
  expect(link.exit, link.out).toBe(0);
  await measure('tmp-link-into-project', '/tmp/rs-link');
  // The installer, not the guest, creates the tree: a guest mkdir of node_modules
  // itself revokes package-tree readiness (ADR-0307 'tree' impact).
  await writeProject(page, '/package.json', '{"name":"rs","version":"1.0.0"}\n');
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
  await writeProject(page, '/.gitignore', 'node_modules\n');
  await settleReactions(page);
  await measure('node_modules-gitignored', 'node_modules/rs-a');
  await measure('dist', 'dist/rs');
  await measure('.git', '.git/rs');
  await measure('.vite', '.vite/rs');
  await measure('tracked-file', 'tracked.txt', 'same');
  await measure('untracked-root', '.');
  await op(page, 'remove', { path: '/.gitignore' });
  await settleReactions(page);
  await measure('node_modules-no-gitignore', 'node_modules/rs-b');

  // Every row: the page and SCM end at the truth after the burst.
  for (const [name, row] of Object.entries(rows)) {
    expect.soft(row.scmFinalIsTruth, `${name}: SCM final answer`).toBe(true);
    expect.soft(row.filesFinalIsTruth, `${name}: Files mirror`).toBe(true);
  }
  // Rows whose writes cannot change the published frame / SCM's answer.
  for (const name of ['tmp', 'home-npm', 'node_modules-gitignored']) {
    expect.soft(rows[name]?.frameChanged, `${name}: frame`).toBe(false);
    expect.soft(rows[name]?.publications, `${name}: publications`).toBe(0);
    expect.soft(rows[name]?.scmRefreshes, `${name}: SCM refreshes`).toBe(0);
  }
  for (const name of ['tmp-then-project', 'tmp-link-into-project']) {
    expect.soft(rows[name]?.frameChanged, `${name}: frame`).toBe(true);
    expect.soft(rows[name]?.publications, `${name}: publications`).toBeGreaterThan(0);
    expect
      .soft(rows[name]?.scmChanges.after, `${name}: SCM sees it`)
      .toBeGreaterThan(rows[name]?.scmChanges.before ?? Number.POSITIVE_INFINITY);
  }
  for (const name of ['dist', '.git', 'node_modules-no-gitignore']) {
    expect.soft(rows[name]?.frameChanged, `${name}: frame`).toBe(false);
    expect.soft(rows[name]?.publications, `${name}: publications`).toBe(0);
  }
  await closeOwner(page);
});

// A hidden Files revision still reaches SCM. Compare the entire page answer, including
// order and history, with the explicit full read after each guest command and after reload.
test('SCM follows guest edits beside real dependencies and survives a reload', async ({ page }) => {
  await gotoHarness(page);
  const boot = {
    workspaceId: `bu-scm-revisions-${Date.now().toString(36)}`,
    template: 'hidden-empty' as const,
    persistence: 'required' as const,
  };
  await bootOwner(page, boot);
  await writeProject(
    page,
    '/package.json',
    '{"name":"ordinary-express","private":true,"dependencies":{"express":"4.21.2"}}\n',
  );
  const lock = registryLock('bu-express');
  if (lock !== undefined) await writeProject(page, '/package-lock.json', lock);
  await writeProject(page, '/tracked', 'original');
  await op(page, 'commit', { paths: '/tracked' });
  const check = async () => {
    const result = await page.evaluate(async (url) => {
      const f = (await import(/* @vite-ignore */ url)) as Fixture;
      const scm = f.currentSessionTools().scm;
      const automatic = scm.snapshot();
      const full = await scm.refresh();
      return { automatic, full };
    }, sealedWorkbenchFixtureUrl);
    expect(result.automatic).toEqual(result.full);
    return result.automatic.changes;
  };
  const run = async (line: string) => {
    const result = await execLine(page, line);
    expect(result.exit, result.out).toBe(0);
    await settleReactions(page);
    return check();
  };
  const guest = (body: string) => run(`node -e "const fs=require('fs');${body}"`);
  const express = expect.objectContaining({ path: '/node_modules/express/index.js', code: '??' });
  expect(await run('npm install')).toContainEqual(express);
  await guest("fs.writeFileSync('.gitignore','node_modules')");
  const file = 'node_modules/express/index.js';
  const installedBytes = () =>
    page.evaluate(
      async ({ url, path }) => {
        const f = (await import(/* @vite-ignore */ url)) as Fixture;
        return Array.from((await f.currentProject().files.readFile(path)).bytes);
      },
      { url: sealedWorkbenchFixtureUrl, path: `/${file}` },
    );
  const original = await installedBytes();
  expect(original.length).toBeGreaterThan(0);
  const copy = 'node_modules/express/copy.js';
  const copied = expect.objectContaining({ path: `/${copy}`, code: '??' });
  expect(await guest(`fs.copyFileSync('${file}','${copy}')`)).not.toContainEqual(copied);
  expect(await guest("fs.unlinkSync('.gitignore')")).toContainEqual(copied);
  const visible = await guest(
    `if(!fs.readFileSync('${file}').equals(fs.readFileSync('${copy}')))throw Error('bytes');fs.writeFileSync('${copy}.new','new')`,
  );
  expect(visible).toContainEqual(expect.objectContaining({ path: `/${copy}.new`, code: '??' }));
  expect(visible).toContainEqual(copied);
  const changed = await guest("fs.writeFileSync('tracked','modified')");
  expect(changed).toContainEqual(expect.objectContaining({ path: '/tracked', code: ' M' }));
  expect(changed).toContainEqual(copied);
  const reverted = await guest("fs.writeFileSync('tracked','original')");
  expect(reverted).not.toContainEqual(expect.objectContaining({ path: '/tracked' }));
  expect(reverted).toContainEqual(express);
  await settleReactions(page);
  await closeOwner(page);
  await page.reload();
  await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
  await bootOwner(page, boot);
  expect(await check()).toContainEqual(express);
  expect(await installedBytes()).toEqual(original);
  const restored = await guest(
    "if(fs.readFileSync('tracked','utf8')!=='original')throw Error('bytes');fs.writeFileSync('after','new')",
  );
  expect(restored).toContainEqual(expect.objectContaining({ path: '/after', code: '??' }));
  await closeOwner(page);
});

// Hold the original answers across guest writes, a forced send, and a change of area.
test('SCM subscribers retain ordered snapshots and diff only current changes', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'bu-scm-ordered' });
  const result = await page.evaluate(async (url) => {
    const fixture = (await import(/* @vite-ignore */ url)) as typeof SealedFixture;
    const tools = fixture.currentSessionTools();
    const { scm } = tools;
    const seen: ReturnType<typeof scm.snapshot>[] = [];
    const throwing = scm.subscribe(() => {
      throw new Error('listener failed');
    });
    const detach = scm.subscribe((value) => seen.push(value));
    try {
      for (const name of ['z', 'a']) {
        const run = await fixture.executeProjectLine(
          `node -e "require('fs').writeFileSync('${name}', '${name}')"`,
        );
        if (run.exit !== 0) throw new Error(run.out);
        await tools.awaitDurability();
        await tools.awaitDurability();
      }
      const automatic = scm.snapshot();
      const change = automatic.changes.find((row) => row.path === '/z');
      if (!change) throw new Error('missing /z');
      const full = await scm.refresh();
      const delivered = seen.slice();
      const diff = await scm.diff(change);
      await scm.stage('/z');
      const stale = await scm.diff(change).then(
        () => null,
        (e: Error) => e.message,
      );
      return {
        order: delivered.map((snapshot) => snapshot.changes.map((row) => row.path)),
        frozen: delivered.every(
          (s) =>
            Object.isFrozen(s) && Object.isFrozen(s.changes) && s.changes.every(Object.isFrozen),
        ),
        automatic,
        full,
        forced: delivered.at(-1),
        distinct: automatic !== delivered.at(-1) && full !== delivered.at(-1),
        text: new TextDecoder().decode(diff.modified.bytes),
        stale,
      };
    } finally {
      detach();
      throwing();
    }
  }, sealedWorkbenchFixtureUrl);
  await closeOwner(page);
  expect(result.order).toEqual([[], ['/z'], ['/a', '/z'], ['/a', '/z']]);
  expect(result.automatic).toEqual(result.full);
  expect(result.forced).toEqual(result.full);
  expect(result.frozen).toBe(true);
  expect(result.distinct).toBe(true);
  expect(result.text).toBe('z');
  expect(result.stale).toContain('not from the current snapshot');
});
