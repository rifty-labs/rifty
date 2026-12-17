#!/usr/bin/env node
/**
 * A page without COOP/COEP installs and builds a real Vite project (`no-coi-build/README.md`).
 *   pnpm bench:no-coi-build run --out <file> [--runs 3]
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
import { accountBytes, distDifferences, renderReport } from './src/no-coi-build-report.mjs';
import { NETWORKS, startBenchServer } from './src/no-coi-build-server.mjs';
import { publishPerfArtifact } from './src/runner-io.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PROJECT = resolve(ROOT, 'tools/perf/no-coi-build/project');
const STORAGES = { memory: 'ephemeral', opfs: 'required' };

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
    return { dist: readTree(join(dir, 'dist')), npm: run('npm', ['--version']).trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function measure(out, runs) {
  execFileSync('pnpm', ['build:libs'], { cwd: ROOT, stdio: 'inherit' });
  const files = await bundleSandbox(ROOT);
  const project = readTree(PROJECT);
  const node = buildInNode();
  const upstream = registryUpstream(process.env);
  const cacheDir = resolve(ROOT, 'node_modules/.cache/rifty-no-coi-build');

  const scenario = async (storage, network, trace = false) => {
    const server = await startBenchServer({ files, upstream, cacheDir, network });
    try {
      const run = await runScenario({ server, project, persistence: STORAGES[storage], trace });
      console.log(`${storage} ${network}${trace ? ' (traced)' : ''}:`, run.time);
      return run;
    } finally {
      await server.close();
    }
  };

  const storages = {};
  let browser;
  for (const storage of Object.keys(STORAGES)) {
    const traced = await scenario(storage, 'localhost', true);
    browser = traced.browserVersion;
    storages[storage] = {
      ...accountBytes(traced, files),
      dist: distDifferences(node.dist, traced.dist),
      samples: Object.fromEntries(Object.keys(NETWORKS).map((network) => [network, []])),
    };
  }
  for (let round = 0; round < runs; round++) {
    for (const [storage, record] of Object.entries(storages)) {
      for (const network of Object.keys(NETWORKS)) {
        const { time, memory, dist, untilBuilt } = await scenario(storage, network);
        const differences = distDifferences(node.dist, dist);
        if (JSON.stringify(differences) !== JSON.stringify(record.dist))
          throw new Error(`${storage} ${network}: dist changed between runs`);
        const fetched = untilBuilt.filter(({ kind }) => kind === 'rifty').length;
        if (fetched !== record.bytes.untilBuilt.total.files.length)
          throw new Error(
            `${storage} ${network}: ${fetched} rifty files fetched, traced run differs`,
          );
        record.samples[network].push({ time, memory });
      }
    }
  }

  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    gitSha: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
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
    storages,
  };
  publishPerfArtifact(resolve(out), `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\n${renderReport(result)}\n\n→ ${resolve(out)}`);
}

const { positionals, values } = parseArgs({
  args: process.argv.slice(2).filter((argument) => argument !== '--'),
  allowPositionals: true,
  options: { out: { type: 'string' }, runs: { type: 'string', default: '3' } },
});
const [command, ...paths] = positionals;
const runs = Number(values.runs);
if (command === 'run' && values.out !== undefined && Number.isInteger(runs) && runs > 0) {
  await measure(values.out, runs);
} else if (command === 'report' && (paths.length === 1 || paths.length === 2)) {
  console.log(renderReport(...paths.map(readJson)));
} else {
  throw new TypeError('usage: run --out <file> [--runs <n>] | report <file> [<head file>]');
}
