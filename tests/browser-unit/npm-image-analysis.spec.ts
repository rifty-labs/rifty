/**
 * ADR-0684 in a COI Workbench: npm's own files load from the image's analysis table, the three
 * passes it stands for (syntax detection, CommonJS analysis, function-body check) run 0 times over
 * them; a guest-written `.js` and a `node_modules` file still take each once. Counted by V8's precise
 * coverage of every Worker (fixtures/worker-coverage.ts), no product seam; `sha512Base64` counts the
 * table's lookups, so a run that loaded none of npm's files cannot pass for one that skipped them.
 * Every record of the table is what a guest realm computes from the image's bytes.
 */
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  removeOwnerPath,
  sourceWorkerAssets,
  writeOwnerFile,
} from './fixtures.ts';
import { type WorkerWatch, freePort, watchWorkers } from './fixtures/worker-coverage.ts';

const port = await freePort();
test.use({ launchOptions: { args: [`--remote-debugging-port=${port}`] } });

const PASSES = ['detectSyntax', 'analyzeCjsSource', 'assertCjsFunctionBody'] as const;
const NAMES = [...PASSES, 'sha512Base64'];
const LOADER = '/module-loader/';
const NONE = { detectSyntax: 0, analyzeCjsSource: 0, assertCjsFunctionBody: 0 };

/** Holds npm in its root `postinstall` until `release` exists: its Worker is read while it lives. */
const HELD_NPM = JSON.stringify({
  name: 'p',
  version: '1.0.0',
  scripts: {
    postinstall: 'touch held; while [ ! -f release ]; do sleep 0.05; done',
  },
});

// Node v24.16.0 with the image's npm 11.21.3 files at NPM_DIR prints `als kept`,
// `patch false true`, `dep dep` (read 2026-12-26).
const GUEST = `const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const npm = process.env.NPM_DIR ?? '/usr/local/lib/node_modules/npm';
const withTempDir = require(\`\${npm}/node_modules/@npmcli/fs/lib/with-temp-dir.js\`);
const shouldPrintPatch = require(\`\${npm}/node_modules/libnpmdiff/lib/should-print-patch.js\`);
const als = new AsyncLocalStorage();
(async () => {
  const seen = await als.run('kept', () => withTempDir('/tmp/x', async () => als.getStore()));
  console.log('als', seen);
  console.log(\`patch \${await shouldPrintPatch('a.png')} \${await shouldPrintPatch('a.js')}\`);
  console.log('dep', require('dep'));
  fs.writeFileSync('held', '');
  const wait = () => (fs.existsSync('release') ? undefined : setTimeout(wait, 20));
  wait();
})();
`;

/** Waits for `release`: its Worker is read while it lives. */
const HOLD = `const fs = require('node:fs');
fs.writeFileSync('held', '');
const wait = () => (fs.existsSync('release') ? undefined : setTimeout(wait, 20));
wait();
`;

const GUEST_ALONE = `const fs = require('node:fs');
console.log('dep', require('dep'));
fs.writeFileSync('held', '');
const wait = () => (fs.existsSync('release') ? undefined : setTimeout(wait, 20));
wait();
`;

async function boot(page: Page, workspaceId: string) {
  await gotoHarness(page);
  const image = buildNpmImage();
  await page
    .context()
    .route('**/assets/npm.bin', (route) =>
      route.fulfill({ body: image, contentType: 'application/octet-stream' }),
    );
  // npm's update check: no registry answer is needed for a run with nothing to install.
  await page.context().route('**/npm-registry/**', (route) => route.fulfill({ status: 404 }));
  await bootOwner(page, {
    workspaceId,
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
    // Coverage finds rifty's functions by module path and name.
    workerAssets: await sourceWorkerAssets(page),
  });
}

/** `line`, read by `read` while the process it starts waits for `release`. */
async function held<T>(page: Page, line: string, read: () => Promise<T>) {
  await removeOwnerPath(page, '/scratch/release').catch(() => {});
  await removeOwnerPath(page, '/scratch/held').catch(() => {});
  const run = execLine(page, line);
  let ended: { exit: number; out: string } | undefined;
  void run.then((result) => {
    ended = result;
  });
  await expect
    .poll(
      async () => {
        // A process that ended before it held: its output, not a timeout.
        if (ended !== undefined) return `${line} ended: ${ended.exit} ${ended.out}`;
        return (await readOwnerFile(page, '/scratch/held')).ok;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const value = await read();
  await writeOwnerFile(page, '/scratch/release', '');
  const result = await run;
  expect(result.exit, result.out).toBe(0);
  return { value, out: result.out };
}

test('npm’s files skip the three passes; a guest file and a node_modules file take them', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  const watch: WorkerWatch = await watchWorkers(port, '/unit-harness.html');
  try {
    await boot(page, 'npm-image-analysis');
    await writeOwnerFile(page, '/scratch/package.json', HELD_NPM);
    // A held process's own Worker answers (a live loader): never a count of no Worker.
    const calls = async () => {
      const { counts, loaders } = await watch.calls(NAMES, LOADER);
      return { ...counts, loaded: loaders > 0 };
    };
    await calls();
    const npm = await held(page, 'npm install --no-audit --no-fund', calls);
    expect(npm.value).toMatchObject({ ...NONE, loaded: true });
    // One lookup (and digest) per npm file read: npm 11.21.3 loads ~540 of them.
    expect(npm.value.sha512Base64).toBeGreaterThan(300);

    await writeOwnerFile(page, '/scratch/x.js', GUEST);
    await writeOwnerFile(
      page,
      '/scratch/node_modules/dep/package.json',
      '{"name":"dep","version":"1.0.0"}',
    );
    await writeOwnerFile(page, '/scratch/node_modules/dep/index.js', "module.exports = 'dep';\n");
    // Without npm's files: what the guest's own two files cost.
    await writeOwnerFile(page, '/scratch/y.js', GUEST_ALONE);
    await calls();
    const alone = await held(page, 'node y.js', calls);
    expect(alone.out).toBe('dep dep\n');
    // y.js and node_modules/dep/index.js; the entry's text is detected twice (main's path).
    expect(alone.value).toEqual({
      detectSyntax: 3,
      analyzeCjsSource: 2,
      assertCjsFunctionBody: 2,
      sha512Base64: 0,
      loaded: true,
    });
    await calls();
    const guest = await held(page, 'node x.js', calls);
    expect(guest.out).toBe('als kept\npatch false true\ndep dep\n');
    // The image's with-temp-dir.js, should-print-patch.js and what they load add none.
    expect({ ...guest.value, sha512Base64: 0 }).toEqual(alone.value);
    expect(guest.value.sha512Base64).toBeGreaterThan(0);
  } finally {
    watch.close();
    await closeOwner(page);
  }
});

/**
 * In a held npm process's own Worker, over the image files it loaded (its `Module._cache`): the
 * table's request + parse + record build (with one digest), its SHA-512 per file (every lookup), and
 * the three passes the records stand for, each timed alone (`performance.now`, same modules). An ES
 * module npm `require`s is in `_cache` too (supports-color, in Node v24.16.0 as well): syntax alone.
 */
const MEASURE = (root: string) => `(async () => {
  const mod = globalThis.process?.mainModule;
  if (!mod || !String(mod.filename).endsWith('/npm/bin/npm-cli.js')) return undefined;
  const src = '/@fs${process.cwd()}/packages';
  const [{ readKernelSyncApi }, table, profile, cjs, rewrite, factory, read] = await Promise.all([
    import(src + '/kernel/src/shared-globals.ts'),
    import(src + '/runtime-js/src/module-loader/analysis-table.ts'),
    import(src + '/runtime-js/src/module-loader/resolver-profile.ts'),
    import(src + '/runtime-js/src/module-loader/cjs.ts'),
    import(src + '/runtime-js/src/module-loader/cjs-source-rewrite.ts'),
    import(src + '/runtime-js/src/module-loader/cjs-factory.ts'),
    import(src + '/runtime-js/src/module-loader/resolved-module-read.ts'),
  ]);
  const fs = mod.require('node:fs');
  const files = Object.keys(mod.constructor._cache).filter((p) => p.startsWith('${root}/') && /\\.c?js$/.test(p));
  const bytes = files.map((p) => new Uint8Array(fs.readFileSync(p)));
  const api = readKernelSyncApi();
  let t = performance.now();
  const lookup = table.analysisTableLookup('${root}', () => api.call('npm.analysis', {}));
  const hit = lookup(bytes[0], files[0]) !== undefined;
  const request = performance.now() - t;
  t = performance.now();
  const records = files.map((path, i) => lookup(bytes[i], path));
  const digests = performance.now() - t;
  const hits = records.filter((record) => record !== undefined).length;
  const texts = bytes.map((b) => read.moduleTexts(b));
  const commonjs = files.map((_, i) => i).filter((i) => records[i]?.cjs !== undefined);
  t = performance.now();
  for (let i = 0; i < files.length; i++) if (files[i].endsWith('.js')) profile.detectSyntax(texts[i].compiled);
  const detect = performance.now() - t;
  t = performance.now();
  const analyses = commonjs.map((i) => cjs.analyzeCjsSource(texts[i].cjs, files[i]));
  const analyze = performance.now() - t;
  t = performance.now();
  commonjs.forEach((i, n) =>
    factory.assertCjsFunctionBody(rewrite.analyzedCjsSource(texts[i].cjs, analyses[n]).source, files[i]));
  const body = performance.now() - t;
  const size = bytes.reduce((n, b) => n + b.length, 0);
  return { files: files.length, commonjs: commonjs.length, bytes: size, hit, hits, request, digests, detect, analyze, body };
})()`;

test('measured: what the table costs an npm process and the pass time it removes', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  // No coverage here: its call counting slows the code it counts.
  const watch = await watchWorkers(port, '/unit-harness.html', false);
  try {
    await boot(page, 'npm-image-analysis-time');
    await writeOwnerFile(page, '/scratch/package.json', HELD_NPM);
    const rows: Record<string, number | boolean>[] = [];
    for (let run = 0; run < 3; run++) {
      await removeOwnerPath(page, '/scratch/node_modules', true).catch(() => {});
      const { value } = await held(page, 'npm install --no-audit --no-fund', () =>
        watch.evaluate(MEASURE('/usr/local/lib/node_modules/npm')),
      );
      const [row, ...others] = value.filter((v) => v !== undefined) as Record<
        string,
        number | boolean
      >[];
      expect(others).toEqual([]);
      expect(row).toMatchObject({ hit: true });
      expect(row!.hits).toBe(row!.files);
      // All but supports-color.
      expect(row!.commonjs).toBe((row!.files as number) - 1);
      rows.push(row!);
    }
    const description = rows
      .map((r) =>
        Object.entries(r)
          .map(
            ([k, v]) => `${k}=${typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(1) : v}`,
          )
          .join(' '),
      )
      .join('\n');
    test.info().annotations.push({ type: 'ms per npm process', description });
    console.log(description);
  } finally {
    watch.close();
    await closeOwner(page);
  }
});

/**
 * In a held guest's own Worker: every `.js` / `.cjs` file under the image's root, read from the
 * mounted image, against its row of the table `npm.analysis` gives this realm — the digest, the
 * length, and the record deep-equal to what this realm's `analyzeModule` (the passes main's loader
 * runs) computes.
 */
const RECORDS = (root: string, entry: string) => `(async () => {
  const mod = globalThis.process?.mainModule;
  if (!mod || !String(mod.filename).endsWith('/${entry}')) return undefined;
  const src = '/@fs${process.cwd()}/packages';
  const [{ readKernelSyncApi }, { analyzeModule }] = await Promise.all([
    import(src + '/kernel/src/shared-globals.ts'),
    import(src + '/runtime-js/src/module-loader/module-analysis.ts'),
  ]);
  const table = JSON.parse(new TextDecoder().decode(readKernelSyncApi().call('npm.analysis', {})));
  const fs = mod.require('node:fs');
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const path = dir + '/' + e.name;
      if (e.isDirectory()) walk(path);
      else if (e.isFile() && /\\.c?js$/.test(path)) files.push(path);
    }
  };
  walk('${root}');
  const t = performance.now();
  const differ = [];
  for (const path of files) {
    const bytes = new Uint8Array(fs.readFileSync(path));
    const row = table[path];
    const computed = JSON.stringify(analyzeModule(path, bytes));
    // The digest by WebCrypto, not the table's own SHA-512.
    const sha = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
    const digest = btoa(String.fromCharCode(...sha));
    if (row?.[0] !== digest || row[1] !== bytes.length || JSON.stringify(row[2]) !== computed)
      differ.push(path);
  }
  const ms = performance.now() - t;
  const extra = Object.keys(table).filter((path) => !files.includes(path));
  return { files: files.length, rows: Object.keys(table).length, differ, extra, ms };
})()`;

test('every record of the table is what a guest realm computes from the image’s bytes', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  const watch = await watchWorkers(port, '/unit-harness.html', false);
  try {
    await boot(page, 'npm-image-analysis-records');
    await writeOwnerFile(page, '/scratch/h.cjs', HOLD);
    const { value } = await held(page, 'node h.cjs', () =>
      watch.evaluate(RECORDS('/usr/local/lib/node_modules/npm', 'h.cjs')),
    );
    const [row, ...others] = value.filter((v) => v !== undefined) as {
      files: number;
      rows: number;
      differ: string[];
      extra: string[];
      ms: number;
    }[];
    expect(others).toEqual([]);
    expect(row!.differ).toEqual([]);
    expect(row!.extra).toEqual([]);
    // npm 11.21.3: 1140 `.js` / `.cjs` files, each with a record (a `.js` has its syntax at least).
    expect(row!.rows).toBe(row!.files);
    expect(row!.files).toBeGreaterThan(1000);
    const description = `${row!.files} files in ${row!.ms.toFixed(0)} ms`;
    test.info().annotations.push({ type: 'records checked', description });
    console.log(description);
  } finally {
    watch.close();
    await closeOwner(page);
  }
});
