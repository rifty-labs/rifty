import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import * as globals from './fixtures/npm-fallback/global.ts';
import * as install from './fixtures/npm-fallback/install.ts';
import {
  type Call,
  FILES,
  ORIGINAL,
  ORIGINAL_SYNC,
  PROJECT_BIN,
  SERVER,
  onNode,
} from './fixtures/npm-fallback/scenario.ts';
import * as scripts from './fixtures/npm-fallback/scripts.ts';

const registryOrigin = new URL(registryUpstream({})).origin;

async function open(
  page: Page,
  image: () => Buffer | undefined,
  files = FILES,
  persistence: 'ephemeral' | 'required' = 'ephemeral',
) {
  let requests = 0;
  await gotoHarness(page);
  await page.context().route('**/assets/npm.bin', (route) => {
    requests++;
    const body = image();
    return body ? route.fulfill({ body }) : route.fulfill({ status: 503 });
  });
  await bootOwner(page, {
    workspaceId: 'npm-fallback',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback',
    persistence,
  });
  await page.evaluate(
    async ({ url, files }) => {
      const f = await import(/* @vite-ignore */ url);
      for (const [name, text] of Object.entries(files))
        await f.writeProjectText(`/scratch/${name}`, text);
    },
    { url: sealedWorkbenchFixtureUrl, files },
  );
  const line = (text: string) => execLine(page, text);
  /** One program starts them in turn: a program of its own for each is most of the row's time. */
  const calls = async (lines: readonly string[]): Promise<Call[]> => {
    const { out } = await line(`node call.cjs ${lines.join(' + ')}`);
    return out
      .trimEnd()
      .split('\n')
      .map((answer) => JSON.parse(answer));
  };
  const call = async (words: string) => (await calls([words]))[0]!;
  return { requests: () => requests, line, call, calls };
}

test('a program finds npm: scripts are rifty’s, what it lacks the image’s', async ({ page }) => {
  // Some 40 processes and the image's build: 1.2 min on CI when each call was a program of its own,
  // over 2 on a machine with ten times more to run than cores.
  test.setTimeout(240_000);
  const node = onNode([PROJECT_BIN, ...ORIGINAL, ...ORIGINAL_SYNC]);
  const image = buildNpmImage();
  const { requests, line, calls } = await open(page, () => image);
  try {
    const own = ['run hello -- a b', 'run hello --silent -- a b', 'run fail', 'update'];
    for (const form of ['exec', 'execFile', 'execSync', 'execFileSync']) {
      const [hello, silent, fail, update] = await calls(own.map((words) => `${form} ${words}`));
      expect(hello).toMatchObject({ code: 0, stderr: '' });
      expect(hello!.stdout).toMatch(/\na,b\n$/);
      expect(silent).toEqual({ code: 0, stdout: 'a,b\n', stderr: '' });
      expect(fail!.code).toBe(3);
      expect(update).toMatchObject({ code: 1, stdout: '' });
      expect(update!.stderr).toContain('npm.update (it changes the tree');
    }
    const answers = await calls([PROJECT_BIN]);
    for (const form of ['inherit', 'sync']) {
      const { out } = await line(`node call.cjs ${form} run hello -- a b`);
      expect(out, form).toMatch(/\na,b\n(?:code|status) \S*0/);
    }
    expect((await line('npm update')).out).toContain('npm.update (it changes the tree');
    // Until a command needs it the prefix is there, without npm.
    expect((await line('ls /usr/local/lib/node_modules')).out).toBe('');
    expect(requests()).toBe(0);

    answers.push(...(await calls([...ORIGINAL, ...ORIGINAL_SYNC])));
    expect(answers).toEqual(await node);
    expect(await line('npm pkg get name')).toEqual({ exit: 0, out: '"app"\n' });
    expect(await line('npx --version')).toEqual({ exit: 0, out: '11.21.3\n' });
    // A tool npm started finds it by `npm_execpath` too: the same table.
    const { out } = await line('npx -c "node call.cjs execpath update"');
    expect(out).toContain('npm.update (it changes the tree');
    // npm would link the workspace in and remove what package.json does not name.
    expect((await line('npm init -w packages/a -y')).exit).toBe(0);
    expect((await line('ls node_modules')).out).toMatch(/\btool\b/);
    expect(requests()).toBe(1);
  } finally {
    await closeOwner(page);
  }
});

// `npm run dev` of a server project: the server's own process is no `node <file>` child (ADR-0150).
test('the dev server’s own process finds npm', async ({ page }) => {
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'npm-dev-server',
    registryOrigin,
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-server',
      id: 'scratch',
      starterId: 'npm-dev-server',
      templateId: 'browser-unit:npm-dev-server',
      files: {
        '/package.json': FILES['package.json'],
        '/.npmrc': FILES['.npmrc'],
        '/server.cjs': SERVER,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/server.cjs',
      port: 3000,
    },
  });
  try {
    const body = await page.evaluate(async (url) => {
      const run = (await import(/* @vite-ignore */ url)).currentProject().run();
      let output = '';
      run.terminal.attach((chunk: string) => {
        output += chunk;
      });
      const ended = run.exited.then((exit: unknown) => {
        throw new Error(`dev server ended: ${JSON.stringify(exit)}\n${output}`);
      });
      const preview = await Promise.race([run.ready, ended]);
      const text = await (await fetch(preview.url, { cache: 'no-store' })).text();
      await run.close();
      return text;
    }, sealedWorkbenchFixtureUrl);
    const answers = { script: 'a\n', original: '"app"\n', update: 1 };
    expect(JSON.parse(body)).toEqual({ exec: answers, execSync: answers });
  } finally {
    await closeOwner(page);
  }
});

test('an image that does not come fails only the command that needs it', async ({ page }) => {
  let image: Buffer | undefined;
  const { line, call } = await open(page, () => image);
  try {
    const failed = await call('exec pkg get name');
    expect(failed).toMatchObject({ code: 1, stdout: '' });
    expect(failed.stderr).toMatch(/^npm: .*npm 11\.21\.3 image: .*503/);
    const typed = await line('npm pkg get name');
    expect(typed.exit).toBe(1);
    expect(typed.out).toMatch(/npm 11\.21\.3 image: .*503/);
    expect((await call('exec run hello -- a')).stdout).toMatch(/\na\n$/);
    image = buildNpmImage();
    expect(await call('exec pkg get name')).toEqual({ code: 0, stdout: '"app"\n', stderr: '' });
  } finally {
    await closeOwner(page);
  }
});

test('a program installs, reinstalls and uninstalls as with npm', async ({ page }) => {
  // Four forms, five commands each: 2.5 min on a machine with ten times more to run than cores.
  test.setTimeout(300_000);
  const forms = ['exec', 'execFile', 'execSync', 'inherit'];
  const exact = [
    'inner.cjs',
    'pair.cjs',
    'stop.cjs SIGTERM',
    'stop.cjs SIGKILL',
    'deeper.cjs',
    'two.cjs',
  ];
  const node = install.onNode([...forms.map((form) => `make.cjs ${form}`), ...exact]);
  await install.routeRegistry(page);
  const { requests, line } = await open(page, () => undefined, install.FILES);
  try {
    const native = await node;
    for (const [i, form] of forms.entries()) {
      // `npm run` in between: its own program's npm waits for nobody.
      const { out } = await line(form === 'inherit' ? 'npm run make' : `node make.cjs ${form}`);
      expect(install.made(out), form).toEqual(install.made(native[i]!));
    }
    for (const [i, program] of exact.entries()) {
      const { out } = await line(`node ${program}`);
      expect(out, program).toBe(native[forms.length + i]);
    }
    expect(requests()).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

test('a global install is npm’s own: its command runs by name, the project stays as it was', async ({
  page,
}) => {
  const node = globals.onNode();
  await install.routeRegistry(page, scripts.answer);
  const image = buildNpmImage();
  const { line } = await open(page, () => image, globals.FILES);
  try {
    expect(JSON.parse((await line('node global.cjs')).out)).toEqual(await node);
    expect((await line('npm install -g greets')).exit).toBe(0);
    expect(await line('greet typed')).toEqual({ exit: 0, out: 'hello typed 0\n' });
    expect((await line('ls')).out).toBe('global.cjs  package.json\n');
    expect((await line('npm uninstall --global greets')).exit).toBe(0);
    expect((await line('greet typed')).exit).toBe(127);
  } finally {
    await closeOwner(page);
  }
});

for (const names of [
  ['order', 'patches', 'edits', 'nests', 'tool'],
  ['bad', 'first', 'own', 'own-killed', 'setting', 'sets', 'policy', 'below'],
  ['optional'],
] as const)
  test(`install scripts run as with npm: ${names.join(', ')}`, async ({ page }) => {
    test.setTimeout(240_000);
    const node = scripts.onNode(names);
    await install.routeRegistry(page, scripts.answer);
    const { line } = await open(page, () => undefined, scripts.FILES);
    try {
      const native = await node;
      for (const [i, name] of names.entries()) {
        const { out } = await line(`node case.cjs run ${name}`);
        expect(scripts.stateIn(out), name).toEqual(native[i]);
      }
    } finally {
      await closeOwner(page);
    }
  });

test('a killed npm takes the script it runs with it: no word of that in what the script writes', async ({
  page,
}) => {
  const node = scripts.linesOnNode(['kill-npm.cjs']);
  await install.routeRegistry(page, scripts.answer);
  const { line } = await open(page, () => undefined, scripts.FILES);
  try {
    expect([scripts.stateIn((await line('node kill-npm.cjs')).out)]).toEqual(await node);
  } finally {
    await closeOwner(page);
  }
});

test('npm lets the scripts of packages end after a signal, undoes the install and fails', async ({
  page,
}) => {
  const lines = [
    'hears SIGTERM',
    'hears SIGINT',
    'naps SIGTERM',
    'hosts SIGTERM',
    'hears SIGTERM SIGTERM',
  ].map((what) => `signal-npm.cjs npm ${what}`);
  const node = scripts.linesOnNode(lines);
  await install.routeRegistry(page, scripts.answer);
  const { line } = await open(page, () => undefined, scripts.FILES);
  try {
    const expected = await node;
    const got = [];
    for (const program of lines) got.push(scripts.stateIn((await line(`node ${program}`)).out));
    const twice = expected.pop()!;
    expect(got.slice(0, -1)).toEqual(expected);
    // The second ends npm at once: npm's tree stays as it was then, rifty puts it back.
    const { code, by, heard, said } = twice;
    expect(got.at(-1)).toMatchObject({ code, by, heard, said });
  } finally {
    await closeOwner(page);
  }
});

test('`npm install <package> &`, `kill %1` while its script runs: npm’s report, status 1', async ({
  page,
}) => {
  const names = ['hears', 'dozes'];
  const node = scripts.linesOnNode(names.map((name) => `signal-npm.cjs group ${name} SIGTERM`));
  await install.routeRegistry(page, scripts.answer);
  const { line } = await open(page, () => undefined, scripts.FILES);
  try {
    for (const [i, { code, heard, files, said }] of (await node).entries()) {
      const name = names[i]!;
      await line(`mkdir ${name} && cd ${name} && echo '{}' > package.json`);
      const { out } = await line(
        `npm install ${name} & until [ -s heard ]; do sleep 0.05; done; kill %1; wait %1; echo "w=$?"; ls | cat; cat heard; cd ..`,
      );
      for (const text of said)
        expect(out).toContain(text.replace('<here>', `/home/project/${name}`));
      expect(out).toContain(`w=${code}\n${files.join('\n')}\n${heard}`);
    }
    // The job's program is npm itself.
    const { out } = await line(
      `mkdir cli && cd cli && echo '{}' > package.json; node /usr/local/lib/node_modules/npm/bin/npm-cli.js install naps & until [ -s heard ]; do sleep 0.05; done; kill %1; wait %1; echo "w=$?"; ls`,
    );
    expect(out).toMatch(/npm error signal SIGTERM\nw=1\nheard\s+package\.json\n$/);
  } finally {
    await closeOwner(page);
  }
});

test('a second `kill` ends `npm install <package> &` whose script outlives the first', async ({
  page,
}) => {
  const node = scripts.linesOnNode(['signal-npm.cjs group hears SIGINT SIGINT']);
  await install.routeRegistry(page, scripts.answer);
  const { line } = await open(page, () => undefined, scripts.FILES);
  try {
    expect(await node).toMatchObject([{ code: null, by: 'SIGINT', said: [] }]);
    const { out } = await line(
      `mkdir twice && cd twice && echo '{}' > package.json; npm install hears & until [ -s heard ]; do sleep 0.05; done; kill -INT %1; sleep 0.3; kill -INT %1; wait %1; echo "w=$?"; ls | cat; cat package.json heard`,
    );
    // The script ends with npm: no `own end`.
    expect(out).toMatch(/w=130\nheard\npackage\.json\n\{\}\nready\nINT\n(?:INT\n)?$/);
    expect(out).not.toMatch(/npm error|install failed/);
  } finally {
    await closeOwner(page);
  }
});

test('install scripts of a typed npm run as those of a program’s', async ({ page }) => {
  test.setTimeout(240_000);
  const names = ['order', 'bad'] as const;
  const node = scripts.onNode(names);
  await install.routeRegistry(page, scripts.answer);
  const { line } = await open(page, () => undefined, scripts.FILES);
  try {
    for (const [i, name] of names.entries()) {
      await line(`node case.cjs make ${name}`);
      for (const native of (await node)[i]!) {
        const { exit, out } = await line(`cd /home/project/${name} && npm ${native.line}`);
        const { out: state } = await line(`cd /home/project && node case.cjs state ${name}`);
        scripts.expectTyped({ exit, out, state: scripts.stateIn(state) }, native, '/home/project');
      }
    }
  } finally {
    await closeOwner(page);
  }
});

test('what scripts and the user changed in packages outlives a failed install, a reload and an edit of package.json', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await install.routeRegistry(page, scripts.answer);
  const project = (version: string) => ({
    'package.json': JSON.stringify({ name: 'app', version, dependencies: { patches: '1.0.0' } }),
  });
  const note = 'node_modules/needed/note.txt';
  const first = await open(page, () => undefined, project('1.0.0'), 'required');
  const { exit, out } = await first.line(`npm install && echo by hand >> ${note}`);
  expect(exit, out).toBe(0);
  const failed = await first.line('npm install fails');
  expect(failed.exit, failed.out).toBe(5);
  await flushOwnerDurable(page);
  await closeOwner(page);
  await page.reload();
  const { line } = await open(page, () => undefined, project('1.0.1'), 'required');
  try {
    const more = await line('npm install second');
    expect(more.exit, more.out).toBe(0);
    expect((await line(`cat ${note} && ls node_modules`)).out.split(/\s+/)).toEqual([
      'patched',
      'by',
      'hand',
      'needed',
      'patches',
      'second',
      '',
    ]);
  } finally {
    await closeOwner(page);
  }
});

test('an install that runs does not hold the first command of the original npm', async ({
  page,
}) => {
  const node = install.onNode(['beside.cjs']);
  const image = buildNpmImage();
  await install.routeRegistry(page);
  const { line } = await open(page, () => image, install.FILES);
  try {
    expect([(await line('node beside.cjs')).out]).toEqual(await node);
  } finally {
    await closeOwner(page);
  }
});
