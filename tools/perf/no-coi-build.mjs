#!/usr/bin/env node
/**
 * A page without COOP/COEP builds a real Vite project from a dependency snapshot, and after
 * `npm install` (`no-coi-build/README.md`).
 *   pnpm bench:no-coi-build run --out <file> [--runs 5]   (0: no times, what load does not change)
 *   pnpm bench:no-coi-build report <file> [<head file>]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { registryUpstream } from '../registry/src/registry-mode.ts';
import { runScenario } from './src/no-coi-build-browser.mjs';
import { bundleSandbox } from './src/no-coi-build-bundle.mjs';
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

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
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

const { positionals, values } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  allowPositionals: true,
  options: { out: { type: 'string' }, runs: { type: 'string', default: '5' } },
});
const [command, ...paths] = positionals;
const runs = Number(values.runs);
if (command === 'run' && values.out !== undefined && Number.isInteger(runs) && runs >= 0) {
  await measure(values.out, runs);
} else if (command === 'report' && (paths.length === 1 || paths.length === 2)) {
  console.log(renderReport(...paths.map(readJson)));
} else {
  throw new TypeError(
    'usage: run --out <file> [--runs <n>] | report <file> [<head file>]; "not slower": no-coi-build/README.md',
  );
}
