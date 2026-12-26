/** rifty's option table and parser against live Node 24.16.0's own (`getCLIOptionsInfo()`). */
import { execFileSync, spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { parseNodeCommandLine, parseWorkerExecArgv } from './node-command-line.ts';
import { NODE_OPTIONS, NODE_OPTION_ALIASES } from './node-option-table.ts';

interface Live {
  readonly options: readonly [
    string,
    { type: number; envVarSettings: number; defaultIsTrue: boolean },
  ][];
  readonly aliases: readonly [string, string[]][];
}

const LIVE_TYPES = ['noop', 'v8', 'bool', 'number', 'number', 'string', 'string', 'list'];

/** Node lists `--stack-trace-limit` as its own number and hands it to V8, which reads it. */
const ownType = (name: string): string =>
  name === '--stack-trace-limit'
    ? 'number'
    : (NODE_OPTIONS.get(name)?.type ?? 'missing').replace(/^v8:.*$/u, 'v8');

function live(): Live {
  expect(process.version).toBe('v24.16.0');
  const program = `const { internalBinding } = require('internal/test/binding');
    const { options, aliases } = internalBinding('options').getCLIOptionsInfo();
    console.log(JSON.stringify({ options: [...options], aliases: [...aliases] }))`;
  const args = ['--no-warnings', '--expose-internals', '-e', program];
  return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' })) as Live;
}

const APART =
  /^--(experimental-shadow-realm|check|watch|watch-path|test|test-force-exit|interactive|prof-process|debug|debug-brk|tls-m\S+)$/u;

/** `--name` or `--name=<a value of its type>`. */
function given(name: string): string {
  if (name === '--input-type') return `${name}=module`;
  if (name === '--unhandled-rejections') return `${name}=throw`;
  const type = NODE_OPTIONS.get(name)?.type;
  if (type === 'number' || type === 'v8:int') return `${name}=1`;
  return type === 'string' || type === 'list' ? `${name}=x` : name;
}

it('has every option and alias of Node, with its type, default and NODE_OPTIONS admission', () => {
  const { options, aliases } = live();
  const listed = options.filter(([name]) => name.startsWith('--'));
  expect(
    listed.map(([name]) => [name, ownType(name), NODE_OPTIONS.get(name)?.inNodeOptions]),
  ).toEqual(
    listed.map(([name, { type, envVarSettings, defaultIsTrue }]) => [
      name,
      `${LIVE_TYPES[type]}${LIVE_TYPES[type] === 'bool' && defaultIsTrue ? '+' : ''}`,
      envVarSettings === 0,
    ]),
  );
  expect([...NODE_OPTION_ALIASES].sort()).toEqual([...aliases].sort());

  // Every further name is a V8 flag of the kind given.
  const text = execFileSync(process.execPath, ['--v8-options'], { encoding: 'utf8' });
  const v8 = new Map(
    [...text.matchAll(/^ {2}(--\S+).*\n\s+type: (\S+)/gmu)].map(([, name, type]) => [name, type]),
  );
  const names = new Set(listed.map(([name]) => name));
  for (const [name, { type }] of NODE_OPTIONS) {
    if (names.has(name) && !type.startsWith('v8:')) continue;
    expect([name, v8.get(name)]).toEqual([name, type === 'v8' ? 'bool' : type.slice(3)]);
  }
});

it("takes the options a Worker's execArgv takes, and names the others as Node does", () => {
  // One refused option keeps the thread from starting, so all are asked at once: but the strings
  // Node checks, those it refuses to see together (said instead) and the one that ends the line.
  const args = [...NODE_OPTIONS]
    .filter(
      ([name, { type, perProcess }]) => perProcess || (type !== 'string' && !APART.test(name)),
    )
    .map(([name]) => given(name));
  const program = `try { new (require('worker_threads').Worker)('', { eval: true, execArgv: ${JSON.stringify(args)} }) }
    catch (error) { console.log(error.message) }`;
  const { stdout } = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8' });
  expect(`Initiated Worker with invalid execArgv flags: ${parseWorkerExecArgv(args).error}\n`).toBe(
    stdout,
  );
});

it('names what it cannot deliver, and only where it is asked for', () => {
  const gap = (...args: string[]) => parseNodeCommandLine([...args, 'main.js']).gap;
  expect(gap('--inspect-brk')).toBe('--inspect-brk');
  expect(gap('--no-inspect-brk')).toBeNull();
  expect(gap('--require-module')).toBeNull();
  expect(gap('--no-experimental-require-module')).toBe('--no-experimental-require-module');
  expect(gap('--unhandled-rejections=throw')).toBeNull();
  expect(gap('--unhandled-rejections', 'warn')).toBe('--unhandled-rejections=warn');
  expect(gap('--dns-result-order=ipv4first')).toBeNull();
  expect(gap('--dns-result-order=ipv6first')).toBe('--dns-result-order=ipv6first');
  for (const option of [
    '--permission',
    // Node refuses these two without --permission, as no other --allow-*.
    '--allow-fs-read=x',
    '--allow-fs-write=x',
    '--experimental-print-required-tla',
    '--experimental-config-file=x',
  ])
    expect(gap(option)).toBe(option);
  expect(gap('--lite-mode')).toBe('--lite-mode');
  expect(gap('--random-seed=1')).toBe('--random-seed=1');
  expect(gap('--noexpose-gc')).toBeNull();
  const loader = '--experimental-loader=./hook.mjs';
  expect(parseNodeCommandLine(['main.js'], loader).gap).toBe(loader);
});

it('runs without what no program loses silently, and says which option asked for it', () => {
  const undelivered = (args: string[], nodeOptions?: string) => {
    const parsed = parseNodeCommandLine([...args, 'main.js'], nodeOptions);
    expect([parsed.error, parsed.gap]).toEqual([null, null]);
    return [...parsed.undelivered].map(([option, missing]) => `${option}: ${missing}`);
  };
  expect(undelivered(['--enable_source_maps'], '--enable-source-maps')).toEqual([
    '--enable-source-maps: stack traces are not mapped yet',
  ]);
  expect(undelivered(['--inspect=9230', '--cpu-prof', '--cpu-prof-dir=x', '--trace-gc'])).toEqual([
    '--inspect: no debugger can attach yet',
    '--cpu-prof: no profile is written yet',
    '--trace-gc: nothing is traced yet',
  ]);
  expect(undelivered([], '--experimental-vm-modules')).toEqual([
    '--experimental-vm-modules: vm.SourceTextModule is not implemented',
  ]);
  expect(undelivered(['--expose_gc'])).toEqual(['--expose-gc: gc is not defined']);
  // Taking one back leaves another that misses the same.
  expect(undelivered(['--trace-exit', '--trace-gc-verbose', '--no-trace-exit'])).toEqual([
    '--trace-gc-verbose: nothing is traced yet',
  ]);
  expect(undelivered(['--max-http-header-size=65536', '--tls-min-v1.0'])).toEqual([
    '--max-http-header-size: http.maxHeaderSize stays 16384 and is not enforced',
    '--tls-min-v1.0: the browser decides TLS versions and ciphers',
  ]);
  expect(undelivered(['--allow-worker'])).toEqual([]);
  // Two texts: each is told once, and either signal ends the process.
  expect(undelivered(['--heapsnapshot-signal=SIGUSR2', '--report-signal=SIGTERM'])).toEqual([
    '--heapsnapshot-signal: the signal writes no heap snapshot and keeps its default effect',
    '--report-signal: the signal writes no report and keeps its default effect',
  ]);
  expect(undelivered(['--report-on-signal'])).toEqual([
    '--report-on-signal: the signal writes no report and keeps its default effect',
  ]);
  expect(undelivered(['--no-experimental-strip-types'])).toEqual([
    '--no-strip-types: types are still stripped',
  ]);
  expect(undelivered(['--experimental-strip-types'])).toEqual([]);
  expect(undelivered(['--no-enable-source-maps'], '--enable-source-maps')).toEqual([]);
  // NODE_OPTIONS may give the flag this belongs to; a launcher does not read it.
  expect(undelivered(['--cpu-prof-dir=x'])).toEqual([]);
  expect(undelivered(['--experimental-eventsource', '--experimental-transform-types'])).toEqual([
    '--experimental-eventsource: EventSource is there only where the browser has it',
    '--experimental-transform-types: enum, namespace and parameter properties are not transformed yet',
  ]);
  expect(undelivered(['--no-extra-info-on-fatal-exception'])).toHaveLength(1);
  expect(undelivered(['--no-enable-source-maps', '--no-inspect', '--report-dir=x'])).toEqual([]);
  // Every listed name is an option of the table.
  const missing = [...NODE_OPTIONS.values()].filter((option) => option.missing !== undefined);
  expect(missing).toHaveLength(77);
  for (const option of missing) expect(option.support).toBe('gap');
});
