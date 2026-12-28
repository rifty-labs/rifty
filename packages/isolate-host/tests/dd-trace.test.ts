/**
 * dd-trace and hot-shots, a StatsD client, in the isolate (`tests/e2e/fixtures/dd-trace.ts`, the
 * browser hosts' own rows) print what they print in Node. Their traces stay in the run: compat isolate-host.md.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import {
  DD_TRACE_FILES,
  DD_TRACE_LOCK,
  DD_TRACE_RUNS,
} from '../../../tests/e2e/fixtures/dd-trace.ts';
import { registryLock } from '../../../tests/registry-locks/locks.ts';
import { inNode, inSandboxRuns } from './package-closure.ts';
import { childOut } from './support.ts';

const app = mkdtempSync(join(tmpdir(), 'isolate-dd-trace-'));
afterAll(() => rmSync(app, { recursive: true, force: true }));
const files = new Map<string, Uint8Array>();

beforeAll(async () => {
  const scenario = new URL(`../../../tests/registry-locks/${DD_TRACE_LOCK}/`, import.meta.url);
  writeFileSync(join(app, 'package.json'), readFileSync(new URL('package.json', scenario)));
  const lock = registryLock(DD_TRACE_LOCK);
  const registry = inject('consumerRegistry');
  if (lock !== undefined) {
    if (registry === undefined) throw new Error('lock mode: global-setup.ts started no route');
    writeFileSync(join(app, 'package-lock.json'), lock);
  }
  // The optional ones are native: neither host loads them.
  const flags = ['--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'];
  await childOut(
    'npm',
    lock === undefined
      ? ['install', ...flags]
      : ['ci', ...flags, '--registry', registry as string, '--cache', join(app, '.npm')],
    { cwd: app },
  );
  for (const entry of readdirSync(join(app, 'node_modules'), { recursive: true }) as string[]) {
    const path = join(app, 'node_modules', entry);
    if (statSync(path).isFile()) files.set(relative(app, path), readFileSync(path));
  }
  for (const [name, text] of Object.entries(DD_TRACE_FILES)) files.set(name, Buffer.from(text));
}, 240_000);

/** The isolate has no poll phase (backlog/runtime-js/loop-phase-of-current-turn): the socket closes first. */
const HERE = new Map([['node order.cjs', 'sent\nimmediate\nclose\n']]);
/** Its agent is a child process, and the isolate has none (ADR-0557). */
const NO_CHILD = 'node sent.cjs';

it.each(DD_TRACE_RUNS)('%s', { timeout: 120_000 }, async (line, stdout) => {
  const program = line.replace('node ', '');
  const node = inNode(files, program, '');
  expect(node).toMatchObject({ stdout, stderr: '', exitCode: 0 });
  const here = await inSandboxRuns(files, program, [[]]);
  if (line === NO_CHILD) {
    const stderr = expect.stringContaining(
      'NotImplementedError: Not implemented: isolate-host.child_process.fork',
    );
    expect(here).toEqual([{ stdout: '', stderr, exitCode: 1 }]);
  } else expect(here).toEqual([{ stdout: HERE.get(line) ?? stdout, stderr: '', exitCode: 0 }]);
});
