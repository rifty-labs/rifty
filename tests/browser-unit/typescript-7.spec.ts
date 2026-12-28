/**
 * TypeScript 7's `tsc` (a native Go program) from the Workbench terminal: its same-version wasip1
 * build runs in its place (ADR-0614). Expected output and exit codes: the native 7.1.2 on Node
 * 24.16.0 + npm 11, same files, 2026-12-23; on a terminal: under a PTY.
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
  writeOwnerFile,
} from './fixtures.ts';
import { reactTsTemplate, routeTscTwin, scenarioFile } from './fixtures/tsc-twin.ts';

const BAD = 'export const count: number = "3";\n';
const ERROR = (path: string) =>
  `${path}(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n`;
const PRETTY = (path: string) =>
  [
    `\x1b[96m${path}\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m14\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.`,
    '',
    '\x1b[7m1\x1b[0m export const count: number = "3";',
    '\x1b[7m \x1b[0m \x1b[91m             ~~~~~\x1b[0m',
    '',
    '',
    `Found 1 error in ${path}\x1b[90m:1\x1b[0m`,
    '',
    '',
  ].join('\n');

async function open(
  page: Page,
  workspaceId: string,
  scenario: string,
  files: Record<string, string>,
  options: { npmImageUrl?: string } = {},
) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId,
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
    registryOrigin: new URL(registryUpstream({})).origin,
    ...options,
  });
  for (const [path, text] of Object.entries({
    ...files,
    'package.json': scenarioFile(scenario, 'package.json'),
    'package-lock.json': scenarioFile(scenario, 'package-lock.json'),
  }))
    await writeOwnerFile(page, `/scratch/${path}`, text);
}

test('a new create-vite react-ts project type-checks and builds with tsc 7', async ({ page }) => {
  test.setTimeout(240_000);
  const twin = await routeTscTwin(page);
  await open(page, 'tsc7-react-ts', 'bu-react-ts', {
    ...reactTsTemplate(),
    'src/assets/hero.png': 'bytes vite copies',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    expect(twin).toEqual([]);

    expect(await execLine(page, 'npx tsc --version')).toEqual({ exit: 0, out: 'Version 7.1.2\n' });
    const check = 'npx tsc --noEmit -p tsconfig.app.json';
    expect(await execLine(page, check)).toEqual({ exit: 0, out: '' });
    // A link by its absolute path, as `ln -s "$PWD/…"` makes it.
    for (const [path, text] of Object.entries({
      'src/real.ts': 'export const one: number = 1;\n',
      'src/uses.ts': "import { one } from './linked';\nexport const two: number = one + one;\n",
      'link.cjs':
        "require('node:fs').symlinkSync(process.cwd() + '/src/real.ts', 'src/linked.ts');\n",
      // Node's tsc.js becomes the native program (execve): nothing after it runs, 'exit' included.
      'inside.mjs':
        "process.on('exit', () => {\n  console.log('exit');\n  process.exitCode = 42;\n});\nprocess.argv.push('--version');\nawait import('./node_modules/typescript/lib/tsc.js');\nconsole.log('returned');\n",
    }))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    expect(await execLine(page, 'node link.cjs')).toEqual({ exit: 0, out: '' });
    expect(await execLine(page, check)).toEqual({ exit: 0, out: '' });
    expect(await execLine(page, 'node inside.mjs')).toEqual({ exit: 0, out: 'Version 7.1.2\n' });
    const build = await execLine(page, 'npm run build');
    expect(build.exit, build.out).toBe(0);
    expect(build.out).toContain('built in');
    expect((await readOwnerFile(page, '/scratch/dist/index.html')).ok).toBe(true);

    await writeOwnerFile(page, '/scratch/src/bad.ts', BAD);
    expect(await execLine(page, check)).toEqual({ exit: 2, out: PRETTY('src/bad.ts') });
    expect((await execLine(page, `${check} | cat`)).out).toBe(ERROR('src/bad.ts'));
    const watch = await execLine(page, 'npx tsc --watch');
    expect(watch.exit, watch.out).toBe(1);
    expect(watch.out).toContain(
      // Node's form of an `Error` the package named itself.
      'Error [NotImplementedError]: Not implemented: typescript.tsc.watch',
    );
    const broken = await execLine(page, 'npm run build');
    expect(broken.exit, broken.out).toBe(2);
    expect(broken.out).not.toContain('built in');
    expect(twin).toEqual(['', '/-/typescript-wasip1-wasm-7.1.2.tgz']);
  } finally {
    await closeOwner(page);
  }
});

const config = (options: object, rest: object) =>
  JSON.stringify({ compilerOptions: { composite: true, types: [], ...options }, ...rest });

test('original npm: project references build, rebuild and fail as with native tsc 7', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await routeTscTwin(page);
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  await open(
    page,
    'tsc7-npm-image',
    'bu-typescript-7',
    {
      '.npmrc': 'update-notifier=false\n',
      'tsconfig.json': JSON.stringify({
        files: [],
        references: [{ path: 'lib' }, { path: 'app' }],
      }),
      'lib/tsconfig.json': config({ outDir: '../out/lib', rootDir: '.' }, {}),
      'lib/index.ts': 'export const one: number = 1;\n',
      'app/tsconfig.json': config(
        { outDir: '../out/app', rootDir: '.' },
        { references: [{ path: '../lib' }] },
      ),
      'app/index.ts': "import { one } from '../lib/index.js';\nexport const two = one + one;\n",
    },
    { npmImageUrl: '/assets/npm.bin' },
  );
  // npx's spinner frames, as real npm's around the program on a terminal.
  const npx = async (line: string) => {
    const { exit, out } = await execLine(page, `npx ${line}`);
    const frames = [...'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'].map((frame) => `${frame}\x1b[1G\x1b[0K`);
    return { exit, out: frames.reduce((text, frame) => text.replaceAll(frame, ''), out) };
  };
  try {
    const install = await execLine(page, 'npm install --no-audit --no-fund');
    expect(install.exit, install.out).toBe(0);
    expect(await npx('tsc -b')).toEqual({ exit: 0, out: '' });
    expect((await readOwnerFile(page, '/scratch/out/app/index.d.ts')).text).toBe(
      'export declare const two: number;\n',
    );
    // Only a comment changes: app's output is up to date but for its time (`path_filestat_set_times`).
    await writeOwnerFile(page, '/scratch/lib/index.ts', '// one\nexport const one: number = 1;\n');
    const touched = await npx('tsc -b --verbose | cat');
    expect(touched.out).toContain("Updating output timestamps of project 'app/tsconfig.json'");
    const settled = await npx('tsc -b --verbose | cat');
    expect(settled.out).toContain("Project 'app/tsconfig.json' is up to date");

    await writeOwnerFile(page, '/scratch/app/bad.ts', BAD);
    expect(await npx('tsc -b')).toEqual({ exit: 2, out: PRETTY('app/bad.ts') });
  } finally {
    await closeOwner(page);
  }
});
