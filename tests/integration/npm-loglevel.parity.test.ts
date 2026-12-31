/**
 * What npm 11.21.3 and rifty's npm print at each `loglevel`, stdout and stderr apart. rifty words
 * its reports in its own way, so a row compares where a report appears; output of the scripts,
 * exit codes and config warnings are compared as they are.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { RegistryClient, computeIntegrity } from '@riftydev/npm-client';
import { type CommandContext, Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotImplementedError } from '../../packages/io/src/index.ts';
import { makePackageTarball } from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createNpmScriptShellCommand } from '../../packages/workbench/src/glue/npm-scripts.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { runNestedShellCommand } from '../../packages/workbench/src/glue/run-nested-shell-command.ts';

const NPM = new URL(
  '../../tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz',
  import.meta.url,
);
const MANIFEST = JSON.stringify({
  name: 'app',
  version: '1.0.0',
  dependencies: { plain: '^1.0.0' },
  scripts: {
    prehi: 'echo pre',
    hi: 'echo out; complain err',
    bad: 'echo out; exit 3',
    level: 'echo "[$npm_config_loglevel]"',
    nested: 'npm run hi',
    args: 'echo args',
  },
});

type Env = Readonly<Record<string, string>>;
interface Setting {
  readonly npmrc?: string;
  readonly env?: Env;
  readonly manifest?: string;
  /** `package.json` of `sub`. */
  readonly sub?: string;
  /** rifty's fast install is configured, and does not answer. */
  readonly eddy?: true;
}
interface Printed {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly installed: boolean;
}

let server: Server;
let origin = '';
let scratch = '';
let run = 0;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-loglevel-'));
  await promisify(execFile)('tar', ['-xzf', NPM.pathname, '-C', scratch]);
  await mkdir(join(scratch, 'bin'));
  const cli = join(scratch, 'package/bin/npm-cli.js');
  await writeFile(
    join(scratch, 'bin/npm'),
    `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`,
  );
  await writeFile(join(scratch, 'bin/complain'), '#!/bin/sh\necho "$@" >&2\n');
  await writeFile(
    join(scratch, 'bin/show'),
    `#!/bin/sh\nfor word; do printf '<%s>' "$word"; done; echo\n`,
  );
  for (const name of ['npm', 'complain', 'show']) await chmod(join(scratch, 'bin', name), 0o755);
  const packages = await Promise.all(
    [
      { name: 'plain', version: '1.0.0' },
      { name: 'scripted', version: '1.0.0', scripts: { postinstall: 'exit 1' } },
    ].map(async (manifest) => {
      const tarball = await makePackageTarball(manifest.name, manifest.version);
      return { manifest, tarball, integrity: await computeIntegrity(tarball) };
    }),
  );
  server = createServer((request, response) => {
    if (/^\/(?:unreachable|eddy)/.test(request.url ?? '')) return request.socket.destroy();
    if (request.url === '/captive') return response.end('<html>');
    const found = packages.find(({ manifest }) => request.url?.startsWith(`/${manifest.name}`));
    if (!found) return response.writeHead(404).end('{}');
    const { manifest, tarball, integrity } = found;
    if (request.url?.endsWith('.tgz')) return response.end(tarball);
    const dist = { integrity, tarball: `${origin}/${manifest.name}/-/${manifest.name}-1.0.0.tgz` };
    response.setHeader('content-type', 'application/json');
    return response.end(
      JSON.stringify({
        name: manifest.name,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { ...manifest, dist } },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

async function npm(
  line: string,
  { npmrc, env, manifest = MANIFEST, sub }: Setting,
): Promise<Printed> {
  const cwd = join(scratch, `project-${run++}`);
  await mkdir(cwd);
  await writeFile(join(cwd, 'package.json'), manifest);
  if (npmrc !== undefined) await writeFile(join(cwd, '.npmrc'), npmrc);
  await mkdir(join(cwd, 'sub'));
  if (sub !== undefined) await writeFile(join(cwd, 'sub/package.json'), sub);
  return new Promise((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', line],
      {
        cwd,
        env: {
          PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
          HOME: scratch,
          npm_config_registry: origin,
          npm_config_cache: `${cwd}-cache`,
          npm_config_update_notifier: 'false',
          npm_config_audit: 'false',
          npm_config_fetch_retries: '0',
          ...env,
        },
      },
      (error, stdout, stderr) =>
        resolve({
          code: error === null ? 0 : Number(error.code),
          stdout,
          stderr,
          installed: existsSync(join(cwd, 'node_modules/plain')),
        }),
    );
  });
}

async function rifty(
  line: string,
  { npmrc, env = {}, manifest = MANIFEST, sub, eddy }: Setting,
): Promise<Printed> {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project');
  await vfs.writeFile('/project/package.json', manifest);
  if (npmrc !== undefined) await vfs.writeFile('/project/.npmrc', npmrc);
  await vfs.mkdir('/project/sub');
  if (sub !== undefined) await vfs.writeFile('/project/sub/package.json', sub);
  const shellWithNpm = (cwd: string, shellEnv: Env, shName?: string): Shell => {
    const shell = new Shell({ cwd, env: { ...shellEnv }, shName });
    shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
    shell.registerCommand('complain', async (args, ctx) => {
      ctx.stderr.write(`${args.join(' ')}\n`);
      return 0;
    });
    shell.registerCommand('show', async (args, ctx) => {
      ctx.stdout.write(`${args.map((word) => `<${word}>`).join('')}\n`);
      return 0;
    });
    return shell;
  };
  const deps = {
    vfs,
    registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
    ...(eddy ? { resolverUrl: `${origin}/eddy` } : {}),
    runScript: (_name: string, command: string, ctx: CommandContext) =>
      runNestedShellCommand(shellWithNpm(ctx.cwd, ctx.env, 'sh'), command, ctx),
  };
  const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps);
  const result = await shellWithNpm('/project', env).run(line);
  await packageAcquisitionAuthority.quiesce();
  return {
    code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    installed: await vfs.exists('/project/node_modules/plain'),
  };
}

/** npm's reports and rifty's as one mark each. `http` and lower logs, `-dd` warned of: npm's alone (compat). */
function marked({ stdout, stderr, ...facts }: Printed) {
  return {
    ...facts,
    stdout: stdout
      .replace(/\n> app@1\.0\.0 \w+\n> .*\n\n/g, '<banner>\n')
      .replace(/^> .*\n/gm, '<banner>\n')
      .replace(/\n(?:added|removed) 1 package in .*\n/, '<report>\n')
      // rifty's first line comes before the work, so before a failure too.
      .replace(/^npm: (?:installing|removing) .*\n/m, '')
      .replace(/(?:^npm: .*\n)+/m, '<report>\n'),
    stderr: stderr
      .replace(/^npm (?:(?:http|info|verbose|silly)\b|warn -ddd? ).*\n/gm, '')
      .replace(/(?:^npm(?: error|:).*\n)+/m, '<error>\n'),
  };
}

const REPORT = '<report>\n';
const BANNERS = '<banner>\npre\n<banner>\nout\n';
const ROWS: readonly (readonly [
  line: string,
  setting: Setting,
  code: number,
  stdout: string,
  stderr: string,
])[] = [
  ['npm install', {}, 0, REPORT, ''],
  ['npm install --silent', {}, 0, '', ''],
  ['npm install -s plain', {}, 0, '', ''],
  ['npm --silent install', {}, 0, '', ''],
  ['npm install --loglevel silent', {}, 0, '', ''],
  ['npm install --loglevel=error', {}, 0, REPORT, ''],
  ['npm install --quiet', {}, 0, REPORT, ''],
  ['npm install -q', {}, 0, REPORT, ''],
  ['npm install -d', {}, 0, REPORT, ''],
  ['npm install --loglevel=warn --silent', {}, 0, '', ''],
  ['npm install --silent --loglevel=warn', {}, 0, REPORT, ''],
  ['npm install', { npmrc: 'loglevel=silent\n' }, 0, '', ''],
  ['npm install', { env: { npm_config_loglevel: 'silent' } }, 0, '', ''],
  ['npm install missing', {}, 1, '', '<error>\n'],
  ['npm install missing --quiet', {}, 1, '', '<error>\n'],
  ['npm install missing --loglevel=error', {}, 1, '', '<error>\n'],
  ['npm install missing --silent', {}, 1, '', ''],
  ['npm install -s && npm uninstall plain', {}, 0, REPORT, ''],
  ['npm install -s && npm uninstall --quiet plain', {}, 0, REPORT, ''],
  ['npm install -s && npm uninstall plain --silent', {}, 0, '', ''],
  ['npm install -s && npm -s rm plain', {}, 0, '', ''],
  ['npm uninstall', {}, 1, '', '<error>\n'],
  ['npm uninstall --quiet', {}, 1, '', '<error>\n'],
  ['npm uninstall --silent', {}, 1, '', ''],
  ['npm uninstall -s plain@1', {}, 1, '', ''],
  ['npm install unreachable --silent', {}, 1, '', ''],
  ['npm install captive --silent', {}, 1, '', ''],
  ['npm install missing --silent', { eddy: true }, 1, '', ''],
  ['npm run hi', {}, 0, BANNERS, 'err\n'],
  ['npm run -s hi', {}, 0, 'pre\nout\n', 'err\n'],
  ['npm run hi --silent', {}, 0, 'pre\nout\n', 'err\n'],
  ['npm run --quiet hi', {}, 0, BANNERS, 'err\n'],
  ['npm run -d hi', {}, 0, BANNERS, 'err\n'],
  ['npm run -s bad', {}, 3, 'out\n', ''],
  ['npm run bad', {}, 3, '<banner>\nout\n', ''],
  ['npm run -s nope', {}, 1, '', ''],
  ['npm run --quiet nope', {}, 1, '', '<error>\n'],
  ['npm test -s', {}, 1, '', ''],
  ['npm run -s', {}, 0, '', ''],
  ['npm run -s', { manifest: '{' }, 1, '', ''],
  ['npm run -s hi', { manifest: '{' }, 1, '', ''],
  ['npm run -s args -- -s x', {}, 0, 'args -s x\n', ''],
  ['npm run args -- --silent', {}, 0, '<banner>\nargs --silent\n', ''],
  // The scripts' own npm works at the level, whichever source named it.
  ['npm run -s nested', {}, 0, 'pre\nout\n', 'err\n'],
  ['npm run -s level', {}, 0, '[silent]\n', ''],
  ['npm run level', {}, 0, '<banner>\n[]\n', ''],
  ['npm run -q level', {}, 0, '<banner>\n[warn]\n', ''],
  ['npm run -dd level', {}, 0, '<banner>\n[verbose]\n', ''],
  ['npm run --verbose level', {}, 0, '<banner>\n[verbose]\n', ''],
  ['npm run -ddd level', {}, 0, '<banner>\n[silly]\n', ''],
  ['npm run level', { npmrc: 'loglevel=silent\n' }, 0, '[silent]\n', ''],
  ['npm run level', { npmrc: 'loglevel=${L}\n', env: { L: 'silent' } }, 0, '[silent]\n', ''],
  ['npm run -q level', { npmrc: 'loglevel=silent\n' }, 0, '<banner>\n[warn]\n', ''],
  [
    'npm run level',
    { npmrc: 'loglevel=silent\n', env: { npm_config_loglevel: 'warn' } },
    0,
    '<banner>\n[warn]\n',
    '',
  ],
  ['npm run hi', { env: { NPM_CONFIG_LOGLEVEL: 'silent' } }, 0, 'pre\nout\n', 'err\n'],
  [
    'npm run level --loglevel=notice',
    { env: { npm_config_loglevel: 'silent' } },
    0,
    '<banner>\n[notice]\n',
    '',
  ],
  // The default, named over another level, is passed on too.
  [
    'npm run level --loglevel=notice',
    { npmrc: 'loglevel=silent\n' },
    0,
    '<banner>\n[notice]\n',
    '',
  ],
  [
    'npm run nested --loglevel=notice',
    { npmrc: 'loglevel=silent\n' },
    0,
    `<banner>\n${BANNERS}`,
    'err\n',
  ],
  ['npm run -s level', { env: { NPM_CONFIG_LOGLEVEL: 'silent' } }, 0, '[silent]\n', ''],
  [
    'npm run -s level',
    { env: { npm_config_loglevel: 'warn', NPM_CONFIG_LOGLEVEL: 'error' } },
    0,
    '[silent]\n',
    '',
  ],
  ['npm run -s nested', { env: { NPM_CONFIG_LOGLEVEL: 'warn' } }, 0, 'pre\nout\n', 'err\n'],
  ['npm run hi', { env: { npm_config_loglevel: '' } }, 0, BANNERS, 'err\n'],
  // A flag npm cannot read leaves the level to the next source.
  ['npm run level --loglevel=bad', { npmrc: 'loglevel=silent\n' }, 0, '[silent]\n', ''],
];

const SCRIPTS = { t: 'echo hi', pret: 'echo pre', postt: 'echo post' };
const SECRET = 'https://demo:example@example.invalid/archive';
const TOKEN = `npm_${'a1B2'.repeat(9)}`;
const BANNER_ROWS: readonly (readonly [line: string, manifest: object, setting?: Setting])[] = [
  ['npm run t', { name: 'pkg', version: '1.0.0', scripts: SCRIPTS }],
  ['npm run t', { scripts: SCRIPTS }],
  ['npm run t', { name: 'pkg', scripts: SCRIPTS }],
  ['npm run t', { version: '1.0.0', scripts: SCRIPTS }],
  ['npm run t', { name: ' @a/pkg ', version: 'v1.0.0', scripts: { t: '  echo hi  ' } }],
  // The words as given, not as the script's shell will read them.
  ["npm run t -- 'a b' '$HOME' ''", { name: 'pkg', version: '1.0.0', scripts: SCRIPTS }],
  ['npm run t -- x', { name: 'pkg', version: '1.0.0', scripts: { t: 'echo 1\necho 2' } }],
  ['npm run t --json', { name: 'pkg', version: '1.0.0', scripts: SCRIPTS }],
  ['npm run t', { scripts: { t: 'npm run u', u: 'echo in' } }],
  ['npm test', { name: 'pkg', version: '1.0.0', scripts: { test: 'echo hi' } }],
  ['npm start', { name: 'pkg', version: '1.0.0', scripts: { start: 'echo hi; exit 3' } }],
  // npm's `json`, from any source, sends it to stderr: stdout is the script's alone.
  ['npm run t', { name: 'pkg', version: '1.0.0', scripts: SCRIPTS }, { npmrc: 'json=true\n' }],
  [
    'npm run t',
    { name: 'pkg', version: '1.0.0', scripts: SCRIPTS },
    { env: { npm_config_json: 'true' } },
  ],
  // Its display reads `0` before npm makes a boolean of it.
  ['npm run t', { name: 'pkg', version: '1.0.0', scripts: SCRIPTS }, { npmrc: 'json=0\n' }],
  [
    'npm run t --no-json',
    { name: 'pkg', version: '1.0.0', scripts: SCRIPTS },
    { npmrc: 'json=true\n' },
  ],
  // npm redacts what it prints, word by word (`@npmcli/redact` `redactLog`); the script gets it whole.
  [`npm run t -- ${SECRET}`, { name: 'pkg', version: '1.0.0', scripts: { t: 'echo' } }],
  ['npm run t', { scripts: { t: `echo ${SECRET}`, pret: `echo --url=${SECRET}` } }],
  [
    'npm run t',
    {
      scripts: {
        t: [
          'true git+https://demo:example@example.invalid/x.git',
          'https://:example@example.invalid https://demo%40x:ex%40mple@example.invalid',
          'https://token@example.invalid https://demo:@example.invalid',
          `"${SECRET}" '${SECRET}'`,
          `${TOKEN} 0f8e3c1a-9b2d-4c5e-8f7a-1b2c3d4e5f60`,
        ].join(' '),
      },
    },
  ],
];

/** What `npm run` prints of its own is npm's, byte for byte. */
it.each(BANNER_ROWS.map(([line, manifest, setting = {}]) => [line, manifest, setting] as const))(
  'script banner: %s %j %j',
  async (line, manifest, given) => {
    const setting = { ...given, manifest: JSON.stringify(manifest) };
    const [node, ours] = await Promise.all([npm(line, setting), rifty(line, setting)]);
    expect(node.stdout + node.stderr).toContain('\n> ');
    expect(ours).toEqual(node);
  },
);

describe('npm loglevel', () => {
  it.each(ROWS)('%s %j', async (line, setting, code, stdout, stderr) => {
    const [node, ours] = await Promise.all([npm(line, setting), rifty(line, setting)]);
    const installed = / install/.test(line) && !/ (?:uninstall|rm)/.test(line) && code === 0;
    expect(marked(node), `${node.stdout}${node.stderr}`).toEqual({
      code,
      stdout,
      stderr,
      installed,
    });
    expect(marked(ours), `${ours.stdout}${ours.stderr}`).toEqual(marked(node));
    if (stdout === '' && stderr === '') expect(ours).toEqual(node);
  });

  it.each([
    '--loglevel=bad',
    '--loglevel -s',
    '--loglevel=',
    '--silent --loglevel',
    '--loglevel -- -s',
  ])('a level npm has no name for is its warning: %s', async (flags) => {
    const line = `npm run level ${flags}`;
    const [node, ours] = await Promise.all([npm(line, {}), rifty(line, {})]);
    expect(node.stderr).toContain('npm warn invalid config Must be one of: silent,');
    expect(marked(ours)).toEqual(marked(node));
  });

  it('such a level in .npmrc or the environment fails the command; npm does not say why', async () => {
    for (const setting of [{ npmrc: 'loglevel=bad\n' }, { env: { npm_config_loglevel: 'bad' } }]) {
      const [node, ours] = await Promise.all([
        npm('npm run hi', setting),
        rifty('npm run hi', setting),
      ]);
      expect(node).toEqual({ code: 1, stdout: '', stderr: '', installed: false });
      expect(ours).toMatchObject({ code: 1, stdout: '', installed: false });
      expect(ours.stderr).toMatch(/^npm: invalid loglevel 'bad' in (?:\.npmrc|the environment);/);
    }
  });

  it("a host whose installer throws exits 1 without a word at silent, unless the refusal is rifty's", async () => {
    const outcome = async (line: string, error: Error) => {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/project');
      const shell = new Shell({ cwd: '/project' });
      const install = async () => {
        throw error;
      };
      shell.registerCommand('npm', createNpmScriptShellCommand({ vfs }, install));
      const { exitCode, stdout, stderr } = await shell.run(line);
      return { exitCode, stdout, stderr };
    };
    const missing = new Error('Failed to fetch packument missing: 404');
    expect(await outcome('npm install missing', missing)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: `npm: ${missing.message}\n`,
    });
    expect(await outcome('npm install -s missing', missing)).toEqual({
      exitCode: 1,
      stdout: '',
      stderr: '',
    });
    const native = Object.assign(new Error('native'), { code: 'ENATIVEUNSUPPORTED' });
    for (const own of [native, new NotImplementedError('npm.workspaces')])
      expect((await outcome('npm install -s', own)).stderr).toBe(`npm: ${own.message}\n`);
  });

  it('what only rifty refuses is said at every level', async () => {
    const script = await rifty('npm install --silent scripted', {});
    expect(script).toMatchObject({ code: 1, stdout: '' });
    expect(script.stderr).toContain('npm-client.lifecycle.postinstall');
    const eddy = await rifty('npm install --silent scripted', { eddy: true });
    expect(eddy).toMatchObject({ code: 1, stdout: '' });
    expect(eddy.stderr).toMatch(/^npm: install failed: /);
    const flag = await rifty('npm install --silent --global-style', {});
    expect(flag).toMatchObject({ code: 1, stdout: '' });
    expect(flag.stderr).toContain("flag '--global-style' not supported");
  });
});

describe('the arguments of a script', () => {
  const manifest = JSON.stringify({
    name: 'app',
    version: '1.0.0',
    scripts: {
      prex: 'show pre',
      x: 'show x',
      postx: 'show post',
      ...Object.fromEntries(['test', 'start', 'stop', 'restart'].map((name) => [name, 'show it'])),
    },
  });
  const x = (words: string) => `<banner>\n<pre>\n<banner>\n<x>${words}\n<banner>\n<post>\n`;
  it.each([
    ['npm run x foo', x('<foo>')],
    ['npm run-script x foo bar', x('<foo><bar>')],
    ["npm run x 'a b' c ''", x('<a b><c><>')],
    [
      `npm run x '$HOME' '*' "it's" 'a;b' '(e)' '#f' '~' 'g{h,i}' -`,
      x("<$HOME><*><it's><a;b><(e)><#f><~><g{h,i}><->"),
    ],
    ['npm run x foo -- bar --baz -- -s', x('<foo><bar><--baz><--><-s>')],
    // npm keeps the flags before `--` for itself, whether it knows them or not.
    ['npm run x --nope', x('')],
    ['npm run x foo --nope bar', x('<foo><bar>')],
    ['npm run x --nope=1 foo', x('<foo>')],
    ['npm run x --if-present foo', x('<foo>')],
    ['npm run -s x foo', '<pre>\n<x><foo>\n<post>\n'],
    ['npm run x --ignore-scripts foo', '<banner>\n<x><foo>\n'],
    ['npm test file.js', '<banner>\n<it><file.js>\n'],
    ["npm test --nope 'a b' -- --watch", '<banner>\n<it><a b><--watch>\n'],
    ['npm start a b', '<banner>\n<it><a><b>\n'],
    ['npm restart a', '<banner>\n<it><a>\n'],
    ['npm stop a', '<banner>\n<it><a>\n'],
  ])('%s', async (line, stdout) => {
    const [node, ours] = await Promise.all([npm(line, { manifest }), rifty(line, { manifest })]);
    expect(marked(node), node.stderr).toMatchObject({ code: 0, stdout });
    expect(marked(ours), ours.stderr).toMatchObject({ code: 0, stdout, stderr: node.stderr });
  });

  it('--prefix runs the script there, --workspace is refused', async () => {
    const sub = '{"name":"app","version":"1.0.0","scripts":{"x":"show sub"}}';
    for (const flag of ['--prefix sub', '--prefix=sub', '-C sub']) {
      const line = `npm run x ${flag}`;
      const [node, ours] = [await npm(line, { sub }), await rifty(line, { sub })];
      expect(marked(node)).toMatchObject({ code: 0, stdout: '<banner>\n<sub>\n' });
      expect(marked(ours), ours.stderr).toEqual(marked(node));
    }
    for (const flag of ['-w sub', '--workspace=sub']) {
      const ours = await rifty(`npm run x ${flag}`, { manifest });
      expect(ours).toMatchObject({ code: 1, stdout: '' });
      expect(ours.stderr).toMatch(/^npm: flag '-[-a-zC]+' not supported for run\n$/);
    }
  });
});
