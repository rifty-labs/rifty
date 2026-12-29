import { InstallScriptError, type InstallScriptPackage } from '@riftydev/npm-client';
import { describe, expect, it, vi } from 'vitest';
import { reportInstallError } from './npm-install-report.ts';
import {
  type PackageScriptStarter,
  installScriptHost,
  reportAsNpm,
  unreviewedScripts,
} from './npm-install-scripts.ts';

const pkg = (name: string, version = '1.2.3', bundled = false): InstallScriptPackage => ({
  ...{ name, version, bundled },
  scripts: { install: 'node a.js', postinstall: 'node b.js' },
});

const starter: PackageScriptStarter = {
  run: async () => ({ code: 0, signal: null, stdout: '', stderr: '' }),
  rename: async () => {},
  remove: async () => {},
  toGuestPath: (path) => path,
};
const denies = (one: InstallScriptPackage, allowScripts: unknown) =>
  installScriptHost(starter, {
    context: { cwd: '/app', env: {}, stdout: { write() {} }, stderr: { write() {} } },
    allowScripts,
  }).denies!(one);

it('a script is a child of the job the install is', async () => {
  const run = vi.fn(starter.run);
  const at = { cwd: '/app', env: {}, stdout: { write() {} }, stderr: { write() {} } };
  const process = { pid: 7, replace: true };
  const context = { ...at, process };
  await installScriptHost({ ...starter, run }, { context, allowScripts: undefined }).run({
    event: 'install',
    command: 'node a.js',
    path: '/app',
    manifest: {},
    env: {},
  });
  expect(run).toHaveBeenCalledWith('node a.js', expect.objectContaining({ process }));
});

it.each([
  ['cypress', {}, '0'],
  ['cypress', { CYPRESS_INSTALL_BINARY: '16.7.0' }, '16.7.0'],
  ['other', {}, undefined],
])("%s with %o: its script is told to leave Cypress's app out", async (name, env, told) => {
  const run = vi.fn(starter.run);
  const context = { cwd: '/app', env, stdout: { write() {} }, stderr: { write() {} } };
  const script = { event: 'postinstall', command: 'x', path: '/app', env: {} } as const;
  await installScriptHost({ ...starter, run }, { context, allowScripts: undefined }).run({
    ...script,
    manifest: { name },
  });
  expect(run.mock.calls[0]?.[1].env.CYPRESS_INSTALL_BINARY).toBe(told);
});

describe('a signal while scripts of packages run', () => {
  const script = { event: 'install', command: 'x', path: '/app', manifest: {}, env: {} } as const;
  const host = (run: PackageScriptStarter['run'], signal?: AbortSignal) => {
    let send = (_signal: string, _line: boolean) => {};
    const release = vi.fn();
    const onSignal: PackageScriptStarter['onSignal'] = (_npm, listener) => {
      send = listener as typeof send;
      return release;
    };
    const at = { cwd: '/app', env: {}, stdout: { write() {} }, stderr: { write() {} } };
    const context = { ...at, process: { pid: 7, replace: true }, ...(signal ? { signal } : {}) };
    const scripts = installScriptHost(
      { ...starter, run, onSignal },
      { context, allowScripts: undefined },
    );
    return { scripts, release, send: (...told: [string, boolean]) => send(...told), context };
  };
  const plan = {} as Parameters<NonNullable<ReturnType<typeof host>['scripts']['during']>>[0];
  const ended = { code: 0, signal: null, stdout: 'said', stderr: '' };

  it('the scripts end, the next ones too, then npm says it was terminated', async () => {
    const aborted: boolean[] = [];
    const { scripts, send, release, context } = host(async (_line, { signal }) => {
      if (aborted.length === 0) send('SIGTERM', false);
      aborted.push(signal!.aborted);
      return ended;
    });
    const error: unknown = await scripts.during!(plan, async () => {
      expect(await scripts.run(script)).toEqual(ended);
      expect(await scripts.run(script)).toEqual(ended);
    }).catch((failure) => failure);
    expect(aborted).toEqual([false, false]);
    expect(release).toHaveBeenCalledOnce();
    let said = '';
    const write = (text: string | Uint8Array) => {
      said += text;
    };
    expect(reportAsNpm(error, { ...context, stderr: { write } })).toBe(1);
    expect(said).toBe('npm error process terminated\nnpm error signal SIGTERM\n');
  });

  it('a script whose `sh` got it too has ended by it, whatever its program made of it', async () => {
    const { scripts, send } = host(async (_line, { signal }) => {
      send('SIGINT', true);
      expect(signal!.aborted).toBe(true);
      return ended;
    });
    const work = async () =>
      expect(await scripts.run(script)).toEqual({ ...ended, code: null, signal: 'SIGINT' });
    await expect(scripts.during!(plan, work)).rejects.toThrow('process terminated');
  });

  it('a cancelled npm ends the script that runs, also after a signal, and says nothing', async () => {
    const cancel = new AbortController();
    let ends: boolean | undefined;
    const { scripts, send, context } = host(async (_line, { signal }) => {
      send('SIGTERM', false);
      cancel.abort();
      ends = signal!.aborted;
      return { ...ended, code: null, signal: 'SIGTERM' };
    }, cancel.signal);
    await scripts.during!(plan, async () => void (await scripts.run(script))).catch(() => {});
    expect(ends).toBe(true);
    const write = vi.fn();
    reportInstallError(cancel.signal.reason, { ...context, stderr: { write } });
    expect(write).not.toHaveBeenCalled();
  });
});

// npm 11.21.3's `script-allowed.js` over the same table (its own tests: test/arborist/script-allowed.js).
describe('`allowScripts`', () => {
  it.each([
    ['a name', { esbuild: false }, true],
    ['every version', { 'esbuild@*': false }, true],
    ['the version', { 'esbuild@1.2.3': false }, true],
    ['one of the versions', { 'esbuild@1.0.0 || 1.2.3': false }, true],
    ['another version', { 'esbuild@1.0.0': false }, false],
    ['a range', { 'esbuild@^1.0.0': false }, false],
    ['a tag', { 'esbuild@latest': false }, false],
    ['another package', { 'esbuild-wasm': false }, false],
    ['allowed', { esbuild: true }, false],
    ['both', { esbuild: true, 'esbuild@1.2.3': false }, true],
    ['nothing', undefined, false],
    ['not an object', 'esbuild', false],
  ])('%s', (_name, allowScripts, denied) => {
    expect(denies(pkg('esbuild'), allowScripts)).toBe(denied);
  });

  it('names a scoped package; a bundled one it does not', () => {
    expect(denies(pkg('@scope/one'), { '@scope/one@1.2.3': false })).toBe(true);
    expect(denies(pkg('esbuild', '1.2.3', true), { esbuild: false })).toBe(false);
  });

  it('is asked for in the warning of what it does not name', () => {
    const all = [pkg('one'), pkg('two'), pkg('carried', '1.0.0', true)];
    expect(unreviewedScripts(all, { one: true, two: false })).toBe('');
    expect(
      unreviewedScripts(all, { 'one@1.2.3': true, 'two@latest': true, 'two@>1': true }),
    ).toBe(`npm warn install-scripts package.json: ignoring "two@latest" — dist-tag specs (@latest, @next, ...) are not allowed; use exact versions joined by "||", or the bare package name, instead
npm warn install-scripts package.json: ignoring "two@>1" — semver ranges (^, ~, >=, <) are not allowed; use exact versions joined by "||" instead
npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
npm warn install-scripts   two@1.2.3 (install: node a.js; postinstall: node b.js)
npm warn install-scripts
npm warn install-scripts Run \`npm install-scripts ls\` to review, or \`npm install-scripts approve <pkg>\` to allow.
`);
  });
});

describe('the report of a failed package script', () => {
  const failed = (command: string, exit: { code: number | null; signal: string | null }) => {
    let said = '';
    const stderr = {
      write(text: string | Uint8Array) {
        said += text;
      },
    };
    const error = new InstallScriptError(
      { command, path: '/app/node_modules/@s/native' },
      { ...exit, stdout: 'said\n', stderr: 'one\ntwo\n' },
    );
    const code = reportAsNpm(error, { cwd: '/app', env: {}, stdout: stderr, stderr });
    expect(code).toBe(exit.code ?? 1);
    return said;
  };

  it('is npm’s', () => {
    expect(failed('node a.js', { code: 5, signal: null })).toBe(
      'npm error code 5\nnpm error path /app/node_modules/@s/native\nnpm error command failed\nnpm error command sh -c node a.js\nnpm error said\nnpm error one\nnpm error two\n',
    );
    expect(failed('node a.js', { code: null, signal: 'SIGKILL' })).toMatch(
      /^npm error path .*\nnpm error command failed\nnpm error signal SIGKILL\nnpm error command sh -c node a\.js\n/,
    );
  });

  it.each(['node-gyp rebuild', 'prebuild-install || node-gyp rebuild', 'node-gyp-build'])(
    'names the package a native build belongs to: %s',
    (command) => {
      expect(failed(command, { code: 127, signal: null })).toContain(
        '\nnpm: @s/native builds a native addon: there is no compiler here',
      );
    },
  );

  it('tells how puppeteer installs, unless told already', () => {
    const report = (env: Readonly<Record<string, string>>, name = 'puppeteer') => {
      let said = '';
      const stderr = {
        write(text: string | Uint8Array) {
          said += text;
        },
      };
      const script = { command: 'node install.mjs', path: `/app/node_modules/${name}` };
      const exit = { code: 1, signal: null, stdout: '', stderr: '' } as const;
      reportAsNpm(new InstallScriptError(script, exit), {
        cwd: '/app',
        env,
        stdout: stderr,
        stderr,
      });
      return said.split('\n').filter((line) => line.startsWith('npm: '));
    };
    expect(report({})).toEqual([
      'npm: puppeteer downloads a browser, and none starts here: set PUPPETEER_SKIP_DOWNLOAD=1 to install it without',
    ]);
    expect(report({ PUPPETEER_SKIP_DOWNLOAD: '1' })).toEqual([]);
    expect(report({}, 'other')).toEqual([]);
  });
});
