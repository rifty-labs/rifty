#!/usr/bin/env node
/**
 * A page without COOP/COEP builds a real Vite project from a dependency snapshot, and after
 * `npm install` (`no-coi-build/README.md`).
 *   pnpm bench:no-coi-build run --out <file> [--runs 5]   (0: no times, what load does not change)
 *   pnpm bench:no-coi-build report <file> [<head file>]
 *   pnpm bench:no-coi-build pairs --base <tree> --head <tree> --storage <memory|opfs> --out <file>
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { registryUpstream } from '../registry/src/registry-mode.ts';
import { bootUninspected, launchUninspected, runScenario } from './src/no-coi-build-browser.mjs';
import { bundleSandbox } from './src/no-coi-build-bundle.mjs';
import {
  PLAN,
  SIDES,
  isQuiet,
  readSeries,
  renderPairs,
  valuesOf,
} from './src/no-coi-build-pairs.mjs';
import {
  accountBytes,
  distDifferences,
  renderReport,
  startSetOf,
} from './src/no-coi-build-report.mjs';
import { NETWORKS, SNAPSHOT_PATH, startBenchServer } from './src/no-coi-build-server.mjs';
import { produceSnapshot } from './src/no-coi-build-snapshot.mjs';
import { publishPerfArtifact } from './src/runner-io.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PROJECT = resolve(ROOT, 'tools/perf/no-coi-build/project');
const STORAGES = { memory: 'ephemeral', opfs: 'required' };
/** The user's route first: the goal's numbers speak of it. */
const ROUTES = ['snapshot', 'install'];

const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const git = (...args) => gitIn(ROOT, ...args);
const readJson = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'));

/** Relative path → base64, for every file under `dir`. */
function readTree(dir) {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.includes('node_modules'))
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [relative(dir, path).replaceAll('\\', '/'), readFileSync(path, 'base64')]),
  );
}

/** The oracle: this Node and its npm install the same lockfile and run the same build. */
function buildInNode() {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-node-'));
  const env = {
    ...process.env,
    PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  };
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  try {
    cpSync(PROJECT, dir, { recursive: true });
    run('npm', ['ci', '--no-audit', '--no-fund']);
    run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
    return {
      dist: readTree(join(dir, 'dist')),
      esbuild: readJson(join(dir, 'node_modules/esbuild/package.json')).version,
      npm: run('npm', ['--version']).trim(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const riftyPaths = (log) =>
  JSON.stringify(
    log
      .filter(({ kind }) => kind === 'rifty')
      .map(({ path }) => path)
      .sort(),
  );

async function measure(out, runs) {
  // The code that is measured, not what the checkout became meanwhile; a result file is not code.
  const source = {
    gitSha: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain', '--', '.', ':!perf/no-coi-build-*.json') !== '',
  };
  execFileSync('pnpm', ['build:libs'], { cwd: ROOT, stdio: 'inherit' });
  const files = await bundleSandbox(ROOT);
  const project = readTree(PROJECT);
  const node = buildInNode();
  const upstream = registryUpstream(process.env);
  const cacheDir = resolve(ROOT, 'node_modules/.cache/rifty-no-coi-build');

  const producer = await startBenchServer({ files, upstream, cacheDir, network: 'localhost' });
  let snapshot;
  try {
    snapshot = await produceSnapshot({
      root: ROOT,
      project: PROJECT,
      registryUrl: `${producer.origin}/npm-registry`,
    });
  } finally {
    await producer.close();
  }

  const scenario = async (route, storage, network, trace = false) => {
    const server = await startBenchServer({
      files,
      upstream,
      cacheDir,
      network,
      snapshot: route === 'snapshot' ? snapshot.archive : undefined,
    });
    try {
      const run = await runScenario({
        server,
        project,
        route,
        snapshot: {
          assetUrl: SNAPSHOT_PATH,
          snapshotId: snapshot.snapshotId,
          templateId: snapshot.templateId,
        },
        persistence: STORAGES[storage],
        trace,
      });
      console.log(`${route} ${storage} ${network}${trace ? ' (traced)' : ''}:`, run.time);
      return run;
    } finally {
      await server.close();
    }
  };

  const scenarios = {};
  const tracedRuns = {};
  let browser;
  for (const route of ROUTES) {
    for (const storage of Object.keys(STORAGES)) {
      const name = `${route} · ${storage}`;
      const traced = await scenario(route, storage, 'localhost', true);
      browser = traced.browserVersion;
      tracedRuns[name] = traced;
      scenarios[name] = {
        ...accountBytes(traced, files),
        esbuild: { node: node.esbuild, rifty: traced.esbuild },
        dist: distDifferences(node.dist, traced.dist),
        samples: Object.fromEntries(Object.keys(NETWORKS).map((network) => [network, []])),
      };
    }
  }
  for (let round = 0; round < runs; round++) {
    for (const [name, record] of Object.entries(scenarios)) {
      const [route, storage] = name.split(' · ');
      for (const network of Object.keys(NETWORKS)) {
        const run = await scenario(route, storage, network);
        const traced = tracedRuns[name];
        if (JSON.stringify(run.dist) !== JSON.stringify(traced.dist))
          throw new Error(`${name} ${network}: dist changed between runs`);
        const phases = (one) => ({
          startSet: startSetOf(one.beforeReady, files),
          untilBuilt: one.untilBuilt,
        });
        for (const [phase, log] of Object.entries(phases(run))) {
          if (riftyPaths(log) !== riftyPaths(phases(traced)[phase]))
            throw new Error(`${name} ${network}: not the traced run's rifty files ${phase}`);
        }
        const { time, memory, sentByReady } = run;
        record.samples[network].push({ time, memory, sentByReady });
      }
    }
  }

  const result = {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    ...source,
    scenarioSha256: createHash('sha256').update(JSON.stringify(project)).digest('hex'),
    environment: {
      node: process.version,
      npm: node.npm,
      browser,
      cpu: cpus()[0]?.model ?? 'unknown',
      platform: `${process.platform}-${process.arch}`,
    },
    networks: NETWORKS,
    nodeDist: Object.fromEntries(
      Object.entries(node.dist).map(([path, content]) => [
        path,
        createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex'),
      ]),
    ),
    snapshot: {
      templateId: snapshot.templateId,
      snapshotId: snapshot.snapshotId,
      profile: snapshot.profile,
      encoding: snapshot.encoding,
      bytes: snapshot.archive.length,
    },
    scenarios,
  };
  publishPerfArtifact(resolve(out), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${renderReport(result)}\n\n→ ${resolve(out)}`);
}

/** Every built file a bundle of `root` can take, path and bytes, as one hash. */
function distHash(root) {
  const dirs = [
    ...readdirSync(resolve(root, 'packages')).map((name) => `packages/${name}/dist`),
    'tools/shadow-registry/dist',
  ].filter((dir) => existsSync(resolve(root, dir)));
  const hash = createHash('sha256');
  let count = 0;
  for (const dir of dirs) {
    const paths = readdirSync(resolve(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
      .sort();
    for (const path of paths) {
      hash
        .update(`${path}\0`)
        .update(readFileSync(resolve(root, path)))
        .update('\0');
      count++;
    }
  }
  return `${hash.digest('hex').slice(0, 16)} (${count} files)`;
}

/**
 * One boot run, launch to close: past it Chrome is killed and the series ends. Slowest run in the
 * records: 0.5 s wall (PR #1008's smoke, pair time / 15, load ~3.5), bootMs 540 ms.
 */
const RUN_DEADLINE_MS = 30_000;

/** Boot pairs of two built trees, `no-coi-build/README.md` §"Not slower"; the record after each pair. */
async function takePairs({ base, head, storage, out }) {
  const path = resolve(out);
  if (existsSync(path)) throw new Error(`${path} exists: a series starts fresh`);
  const roots = { base: resolve(base), head: resolve(head) };
  const hashes = () => ({ base: distHash(roots.base), head: distHash(roots.head) });
  const record = {
    kind: 'no-coi-build boot pairs',
    generatedAt: new Date().toISOString(),
    storage,
    network: 'localhost',
    plan: PLAN,
    trees: Object.fromEntries(
      Object.entries(roots).map(([side, root]) => [
        side,
        {
          root,
          gitSha: gitIn(root, 'rev-parse', 'HEAD'),
          dirty: gitIn(root, 'status', '--porcelain') !== '',
        },
      ]),
    ),
    environment: {
      node: process.version,
      cpu: cpus()[0]?.model ?? 'unknown',
      platform: `${process.platform}-${process.arch}`,
    },
    hashes: { before: hashes() },
    pairs: [],
    readings: [],
    verdict: 'more pairs',
  };
  const files = { base: await bundleSandbox(roots.base), head: await bundleSandbox(roots.head) };
  files.base2 = files.base;
  const upstream = registryUpstream(process.env);
  const cacheDir = resolve(ROOT, 'node_modules/.cache/rifty-no-coi-build');
  const boot = async (side) => {
    const server = await startBenchServer({
      files: files[side],
      upstream,
      cacheDir,
      network: 'localhost',
    });
    const signal = AbortSignal.timeout(RUN_DEADLINE_MS);
    try {
      const browser = await launchUninspected({ signal });
      try {
        const run = await bootUninspected(browser, { server, persistence: STORAGES[storage] });
        record.environment.browser = run.browserVersion;
        return run.bootMs;
      } finally {
        await browser.close();
      }
    } catch (error) {
      if (signal.aborted)
        throw new Error(`a run took over ${RUN_DEADLINE_MS / 1000} s`, { cause: error });
      throw error;
    } finally {
      await server.close();
    }
  };
  const uptime = () => execFileSync('uptime', { encoding: 'utf8' }).trim();
  const save = () => {
    const { readings, verdict } = readSeries(record.pairs, record.hashes);
    Object.assign(record, { readings, verdict });
    publishPerfArtifact(path, `${JSON.stringify(record, null, 2)}\n`);
  };

  while (!readSeries(record.pairs, record.hashes).stop) {
    const waiting = Date.now();
    while (loadavg()[0] > PLAN.startLoad && Date.now() - waiting < PLAN.waitMs) await sleep(5_000);
    const pair = {
      at: new Date().toISOString(),
      waitedMs: Date.now() - waiting,
      loadBefore: loadavg()[0],
      uptimeBefore: uptime(),
      runs: Object.fromEntries(SIDES.map((side) => [side, []])),
    };
    for (let run = 0; run < PLAN.runsPerSide; run++) {
      for (const side of SIDES) pair.runs[side].push(await boot(side));
    }
    Object.assign(pair, { loadAfter: loadavg()[0], uptimeAfter: uptime() }, valuesOf(pair.runs));
    pair.quiet = isQuiet(pair);
    record.pairs.push(pair);
    save();
    const sides = SIDES.map((side) => `${side} ${pair[side].toFixed(1)}`).join(' ');
    const quiet = pair.quiet ? '' : ' (not quiet)';
    console.log(
      `pair ${record.pairs.length}: load1 ${pair.loadBefore} → ${pair.loadAfter}${quiet}, ms ${sides}`,
    );
  }
  record.hashes.after = hashes();
  save();
  console.log(`\n${renderPairs(record)}\n\n→ ${path}`);
}

const { positionals, values } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    runs: { type: 'string', default: '5' },
    base: { type: 'string' },
    head: { type: 'string' },
    storage: { type: 'string' },
  },
});
const [command, ...paths] = positionals;
const runs = Number(values.runs);
if (command === 'run' && values.out !== undefined && Number.isInteger(runs) && runs >= 0) {
  await measure(values.out, runs);
} else if (
  command === 'pairs' &&
  values.out !== undefined &&
  values.base !== undefined &&
  values.head !== undefined &&
  Object.hasOwn(STORAGES, values.storage ?? '')
) {
  await takePairs(values);
} else if (command === 'report' && (paths.length === 1 || paths.length === 2)) {
  console.log(renderReport(...paths.map(readJson)));
} else {
  throw new TypeError(
    'usage: run --out <file> [--runs <n>] | report <file> [<head file>] | pairs --base <tree> --head <tree> --storage <memory|opfs> --out <file>; "not slower": no-coi-build/README.md',
  );
}
