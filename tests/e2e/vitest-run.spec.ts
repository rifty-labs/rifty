import { type Page, expect, test } from '@playwright/test';
import {
  bootShell,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

// Acceptance of goal vitest-run-in-browser; durable evidence below.
// Expected lines/counts/exit codes = real-Node oracle (Node v24.16.0, npm 11.17.0) in
// docs/backlog/runtime-js/reference/vitest-run-acceptance-evidence.md. Timing/ANSI not claimed (I4).

const MANIFEST = {
  type: 'module',
  scripts: { test: 'vitest run' },
  devDependencies: { vitest: '4.1.11' },
  overrides: { vite: '8.4.1' },
};

const CONFIG = [
  "import { defineConfig } from 'vitest/config';",
  "export default defineConfig({ test: { include: ['src/**/*.test.ts'] } })",
];

const SUM = ['export const sum = (a: number,', '  b: number): number => a + b'];

// Multi-line on purpose: the failure location (9:21) crosses the vm/source-map path.
function sumTest(secondExpected: number): string[] {
  return [
    "import { expect, test } from 'vitest';",
    "import { sum } from './sum';",
    '',
    "test('first sum', () => {",
    '  expect(sum(1, 2)).toBe(3);',
    '});',
    '',
    "test('second sum', () => {",
    `  expect(sum(1, 2)).toBe(${String(secondExpected)});`,
    '});',
  ];
}

// vitest's default include collects this; the config's `include` must not.
const DECOY = [
  "import { test } from 'vitest';",
  "test('DECOY-COLLECTED', () => {",
  "  throw new Error('DECOY-COLLECTED: include glob ignored');",
  '});',
];

/** `printf` FORMAT writing `lines` verbatim (no `%`/`\` in these sources). */
function writeFile(path: string, lines: readonly string[]): string {
  const body = `${lines.join('\\n')}\\n`;
  return `printf '${body.replaceAll("'", "'\\''")}' > ${path}`;
}

function seedLine(manifest: object, secondExpected = 4): string {
  return [
    // The starter ships node_modules/vite@7.3.6; the scenario starts clean.
    'rm -rf node_modules package-lock.json',
    'mkdir -p src test',
    writeFile('package.json', [JSON.stringify(manifest)]),
    writeFile('vitest.config.ts', CONFIG),
    writeFile('src/sum.ts', SUM),
    writeFile('src/sum.test.ts', sumTest(secondExpected)),
    writeFile('test/decoy.test.ts', DECOY),
  ].join(' && ');
}

// `node:assert` in a TypeScript test; what real Node's vitest 4.1.11 prints of it.
const ASSERTS = [
  "import assert from 'node:assert';",
  "import strict from 'node:assert/strict';",
  "import { test } from 'vitest';",
  'interface Config { port: number }',
  'const config: Config = { port: 1 };',
  "test('deepStrictEqual', () => {",
  '  assert.deepStrictEqual(config, { port: 2 });',
  '});',
  "test('ok quotes the call', () => {",
  '  assert(config.port   > 2);',
  '});',
  "test('throws', () => {",
  "  strict.throws(() => { throw new Error('x'); }, { message: 'y' });",
  '});',
  "test('rejects', async () => {",
  "  await strict.rejects(Promise.reject(new Error('x')), /^Error: x$/);",
  '});',
];
const ASSERT_REPORT = [
  [
    'AssertionError: Expected values to be strictly deep-equal:',
    '+ actual - expected',
    '',
    '  {',
    '+   port: 1',
    '-   port: 2',
    '  }',
  ],
  ['AssertionError: The expression evaluated to a falsy value:', '', '  (config.port > 2)'],
  ['  Comparison {', "+   message: 'x'", "-   message: 'y'", '  }'],
  ['❯ src/assert.test.ts:7:10'],
  ['❯ src/assert.test.ts:10:3'],
  ['❯ src/assert.test.ts:13:10'],
].map((lines) => lines.join('\n'));

// Mocks of the project's own files: `vi.mock` finds the calling file by its stack.
const TWICE = ["import { sum } from './sum';", 'export const twice = () => sum(1, 2) + sum(1, 2);'];
const MOCKS = {
  factory: [
    "import { expect, test, vi } from 'vitest';",
    "import { twice } from './twice';",
    "vi.mock('./sum', () => ({ sum: () => 7 }));",
    "test('factory', () => { expect(twice()).toBe(14); });",
    "test('actual', async () => {",
    "  const { sum } = await vi.importActual<typeof import('./sum')>('./sum');",
    '  expect(sum(1, 2)).toBe(3);',
    '});',
  ],
  automock: [
    "import { expect, test, vi } from 'vitest';",
    "import { sum } from './sum';",
    "import { twice } from './twice';",
    "vi.mock('./sum');",
    "test('automock', () => {",
    '  vi.mocked(sum).mockReturnValue(5);',
    '  expect(twice()).toBe(10);',
    '});',
    "test('doMock', async () => {",
    '  vi.resetModules();',
    "  vi.doMock('./sum', () => ({ sum: () => 1 }));",
    "  expect((await import('./twice')).twice()).toBe(2);",
    '});',
  ],
};

// Every `vite` dir anywhere under node_modules + the lock's vite entries.
const TREE_PROBE = `node -e '${[
  'const fs=require("fs"),path=require("path");const found=[];',
  'const walk=(dir)=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(!e.isDirectory())continue;',
  'const p=path.join(dir,e.name);if(e.name.startsWith("@")){walk(p);continue;}',
  'if(e.name==="vite"&&fs.existsSync(path.join(p,"package.json")))found.push(p+"@"+JSON.parse(fs.readFileSync(path.join(p,"package.json"),"utf8")).version);',
  'const nm=path.join(p,"node_modules");if(fs.existsSync(nm))walk(nm);}};walk("node_modules");',
  'console.log("VITE-DIRS="+JSON.stringify(found));',
  'const lock=JSON.parse(fs.readFileSync("package-lock.json","utf8"));',
  'console.log("LOCK-VITE="+JSON.stringify(Object.keys(lock.packages).filter((k)=>/(^|\\/)node_modules\\/vite$/.test(k)).map((k)=>k+"@"+lock.packages[k].version)));',
  'console.log("VITEST="+JSON.parse(fs.readFileSync("node_modules/vitest/package.json","utf8")).version);',
  'console.log("WASM32="+fs.existsSync("node_modules/@rolldown/binding-wasm32-wasi/package.json"));',
].join('')}'`;

interface CommandResult {
  readonly output: string;
  readonly exitCode: number;
}

/** Exit code only — long lines soft-wrap, so their echo is not sliced. */
async function exitOf(page: Page, line: string, timeout: number): Promise<number> {
  await runTerminalLineSettled(page, line, timeout);
  return terminalHistoryExitCode(page, line);
}

async function run(page: Page, line: string, timeout: number): Promise<CommandResult> {
  await runTerminalLineSettled(page, line, timeout);
  const buffer = await terminalBuffer(page);
  const start = buffer.lastIndexOf(`> ${line}`);
  if (start < 0) throw new Error(`terminal command echo missing for ${line}`);
  return {
    output: buffer.slice(start + line.length + 2),
    exitCode: await terminalHistoryExitCode(page, line),
  };
}

async function bootScenario(
  page: Page,
  manifest: object,
  lockScenario?: string,
  secondExpected?: number,
): Promise<void> {
  await bootShell(page);
  await openShellTerminal(page);
  // Lock mode (ADR-0586): the install replays a committed npm lock of `manifest`, fetched
  // while the starter tree still lets `node` run; the seed line drops that tree.
  const locked =
    lockScenario !== undefined &&
    (await seedRegistryScenario(page, lockScenario, { 'package-lock.json': 'registry-lock.json' }));
  expect(await exitOf(page, seedLine(manifest, secondExpected), 30_000)).toBe(0);
  if (locked) expect(await exitOf(page, 'mv registry-lock.json package-lock.json', 30_000)).toBe(0);
}

async function install(page: Page): Promise<string> {
  const result = await run(page, 'npm install', 300_000);
  expect(result.exitCode, result.output).toBe(0);
  return result.output;
}

// A wall on the claimed path (I6) or a startup error printed before exit.
const CLAIMED_PATH_WALL = /Startup Error|ModuleLoadError|SyntaxError|Not implemented:/u;

// Reporter lines common to TTY and non-TTY Node runs (evidence §Oracle).
function expectFailingRun(output: string, verbose: boolean): void {
  expect(output).toMatch(/RUN\s+v4\.1\.11 /u);
  if (verbose) {
    expect(output).toMatch(/✓ src\/sum\.test\.ts > first sum/u);
    expect(output).toMatch(/× src\/sum\.test\.ts > second sum/u);
    expect(output).toMatch(/→ expected 3 to be 4 \/\/ Object\.is equality/u);
  } else {
    expect(output).toMatch(/❯ src\/sum\.test\.ts \(2 tests \| 1 failed\)/u);
    expect(output).toMatch(/✓ first sum/u);
    expect(output).toMatch(/× second sum/u);
  }
  expect(output).toMatch(/FAIL\s+src\/sum\.test\.ts > second sum/u);
  expect(output).toContain('AssertionError: expected 3 to be 4 // Object.is equality');
  expect(output).toMatch(/^- Expected\s*$/mu);
  expect(output).toMatch(/^\+ Received\s*$/mu);
  expect(output).toMatch(/^- 4\s*$/mu);
  expect(output).toMatch(/^\+ 3\s*$/mu);
  expect(output).toMatch(/❯ src\/sum\.test\.ts:9:21/u);
  expect(output).toMatch(/ 9\| {3}expect\(sum\(1, 2\)\)\.toBe\(4\);/u);
  expect(output).toMatch(/Test Files\s+1 failed \(1\)/u);
  expect(output).toMatch(/Tests\s+1 failed \| 1 passed \(2\)/u);
  expect(output).not.toContain('DECOY-COLLECTED');
  expect(output).not.toMatch(CLAIMED_PATH_WALL);
}

function expectPassingRun(output: string, verbose: boolean): void {
  expect(output).toMatch(/RUN\s+v4\.1\.11 /u);
  if (verbose) {
    expect(output).toMatch(/✓ src\/sum\.test\.ts > first sum/u);
    expect(output).toMatch(/✓ src\/sum\.test\.ts > second sum/u);
  } else {
    expect(output).toMatch(/✓ src\/sum\.test\.ts \(2 tests\)/u);
  }
  expect(output).toMatch(/Test Files\s+1 passed \(1\)/u);
  expect(output).toMatch(/Tests\s+2 passed \(2\)/u);
  expect(output).not.toMatch(/FAIL|failed/u);
  expect(output).not.toContain('DECOY-COLLECTED');
  expect(output).not.toMatch(CLAIMED_PATH_WALL);
}

const RUNS = [
  { line: 'vitest run', verbose: false },
  { line: 'npm test', verbose: false },
  { line: 'vitest run --reporter=verbose', verbose: true },
  { line: 'vitest run --pool=forks', verbose: false },
  { line: 'vitest run --pool=threads', verbose: false },
  { line: 'vitest run --pool=threads --reporter=verbose', verbose: true },
] as const;

test.describe('vitest 4.1.11 on vite 8.4.1 in the browser shell', () => {
  test('npm install + vitest run report Node results and exit codes on both pools', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(900_000);

    await bootScenario(page, MANIFEST, 'e2e-vitest-4.1.11');
    const installed = await install(page);
    expect(installed).toContain('lightningcss-wasm@1.33.0');
    expect(installed).toContain('substituted from shadow registry');
    expect(await exitOf(page, TREE_PROBE, 60_000)).toBe(0);
    const buffer = await terminalBuffer(page);
    const tree = buffer.slice(buffer.lastIndexOf('VITE-DIRS='));
    expect(tree).toContain('VITE-DIRS=["node_modules/vite@8.4.1"]');
    expect(tree).toContain('LOCK-VITE=["node_modules/vite@8.4.1"]');
    expect(tree).toContain('VITEST=4.1.11');
    expect(tree).toContain('WASM32=true');

    for (const { line, verbose } of RUNS) {
      const result = await run(page, line, 180_000);
      expect(result.exitCode, `${line}\n${result.output}`).toBe(1);
      expectFailingRun(result.output, verbose);
      if (line === 'npm test') expect(result.output).toContain('> vitest run');
    }

    expect(await exitOf(page, writeFile('src/sum.test.ts', sumTest(3)), 30_000)).toBe(0);
    for (const { line, verbose } of RUNS) {
      const result = await run(page, line, 180_000);
      expect(result.exitCode, `${line}\n${result.output}`).toBe(0);
      expectPassingRun(result.output, verbose);
      if (line === 'npm test') expect(result.output).toContain('> vitest run');
    }

    expect(await exitOf(page, writeFile('src/assert.test.ts', ASSERTS), 30_000)).toBe(0);
    const asserts = await run(page, 'vitest run src/assert.test.ts', 180_000);
    expect(asserts.exitCode, asserts.output).toBe(1);
    const shown = asserts.output.replaceAll('\r', '');
    for (const part of ASSERT_REPORT) expect(shown).toContain(part);
    expect(shown).toMatch(/Tests\s+3 failed \| 1 passed \(4\)/u);
    expect(await exitOf(page, 'rm src/assert.test.ts', 30_000)).toBe(0);

    for (const [name, lines] of Object.entries({
      'twice.ts': TWICE,
      'factory.test.ts': MOCKS.factory,
      'automock.test.ts': MOCKS.automock,
    }))
      expect(await exitOf(page, writeFile(`src/${name}`, lines), 30_000)).toBe(0);
    for (const pool of ['forks', 'threads']) {
      const mocks = await run(page, `vitest run --pool=${pool} mock factory`, 180_000);
      expect(mocks.exitCode, mocks.output).toBe(0);
      expect(mocks.output).toMatch(/Tests\s+4 passed \(4\)/u);
    }
    expect(
      await exitOf(page, 'rm src/twice.ts src/factory.test.ts src/automock.test.ts', 30_000),
    ).toBe(0);

    // Watch-mode ⚠️ boundary: with a non-TTY stdin bare `vitest` runs once (Node
    // `vitest < /dev/null`, evidence §Oracle — outside the claim). The terminal is a
    // TTY (ADR-0619), where vitest watches, so stdin is an empty file (no /dev/null).
    expect(await exitOf(page, "printf '' > empty-stdin", 30_000)).toBe(0);
    const once = await run(page, 'vitest < empty-stdin', 180_000);
    expect(once.exitCode, `vitest\n${once.output}`).toBe(0);
    expectPassingRun(once.output, false);

    // Bare `vitest` typed in the tab: its stdin is the terminal, so vitest watches, as Node
    // 24.16.0 under a PTY with a clean env (no agent variables): `h` prints the help, Enter
    // reruns all, `q` exits 0 (rifty-npm-pnpm-research/terminal-tty/vitest-measure/node-pty.txt).
    await runTerminalLine(page, 'vitest');
    const tail = async (from: string): Promise<string> => {
      const buffer = await terminalBuffer(page);
      return buffer.slice(buffer.lastIndexOf(from));
    };
    const WAITING =
      /PASS\s+Waiting for file changes\.\.\.\s+press h to show help, press q to quit/u;
    await expect.poll(() => tail('> vitest'), { timeout: 180_000 }).toMatch(WAITING);
    const watching = await tail('> vitest');
    expect(watching).toMatch(/DEV\s+v4\.1\.11 \/home\/project/u);
    expect(watching).toMatch(/Tests\s+2 passed \(2\)/u);
    expect(watching).not.toMatch(CLAIMED_PATH_WALL);
    const tab = page.locator('.rf-terminal-tab[data-active="true"]');
    await expect(tab).toHaveAttribute('data-running', 'true');
    await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
    await page.keyboard.type('h');
    await expect
      .poll(() => tail('Watch Usage'), { timeout: 30_000 })
      .toMatch(/press a, return to rerun all tests[\s\S]*press q to quit/u);
    await page.keyboard.press('Enter');
    await expect
      .poll(() => tail('RERUN'), { timeout: 120_000 })
      .toMatch(/RERUN\s+rerun all tests x1[\s\S]*Tests\s+2 passed \(2\)[\s\S]*Waiting for file/u);
    await page.keyboard.type('q');
    await expect(tab).toHaveAttribute('data-running', 'false', { timeout: 60_000 });
    expect(await terminalHistoryExitCode(page, 'vitest')).toBe(0);
    expect(await tail('RERUN')).not.toMatch(CLAIMED_PATH_WALL);
  });

  // Manifest precondition: without the pin, vitest's `vite` edge resolves latest Vite. Its
  // lightningcss range installs through the COI range twin at the same version (ADR-0543); vitest
  // on that Vite is not claimed. Fresh resolution of `latest` is the subject, so a lock cannot
  // carry it (ADR-0586 §What leaves).
  test(
    'unpinned vite edge resolves latest Vite and installs its lightningcss range twin',
    { tag: '@registry-nightly' },
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
      test.setTimeout(600_000);
      const { overrides: _pin, ...organic } = MANIFEST;
      await bootScenario(page, organic);
      const unpinned = await run(page, 'npm install', 300_000);
      expect(unpinned.exitCode, unpinned.output).toBe(0);
      expect(unpinned.output).toContain('substituted from shadow registry');
      // read through fs: neither lightningcss (native or facade) nor the twin exports ./package.json
      const sameVersion = `node -e 'const v=(n)=>JSON.parse(require("fs").readFileSync("node_modules/"+n+"/package.json","utf8")).version;process.exit(v("lightningcss")===v("lightningcss-wasm")?0:1)'`;
      expect(await exitOf(page, sameVersion, 60_000)).toBe(0);
    },
  );

  test('unclaimed modes fail loudly with a named ceiling, never a silent pass', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(900_000);

    const ceilingManifest = {
      ...MANIFEST,
      devDependencies: {
        ...MANIFEST.devDependencies,
        jsdom: '30.0.1',
        'happy-dom': '20.0.0',
        '@vitest/coverage-v8': '4.1.11',
        '@vitest/browser-playwright': '4.1.11',
        playwright: '1.60.0',
      },
    };
    // Passing tests: exit 1 below can only come from the mode's ceiling.
    await bootScenario(page, ceilingManifest, 'e2e-vitest-ceilings', 3);
    await install(page);

    async function expectCeiling(line: string, ...named: readonly (string | RegExp)[]) {
      const result = await run(page, line, 180_000);
      expect(result.exitCode, `${line}\n${result.output}`).toBe(1);
      for (const part of named) {
        if (typeof part === 'string') expect(result.output).toContain(part);
        else expect(result.output).toMatch(part);
      }
      expect(result.output).not.toMatch(/Tests\s+2 passed/u);
    }

    for (const environment of ['jsdom', 'happy-dom']) {
      const dom = await run(page, `vitest run --environment=${environment}`, 180_000);
      expect(dom.exitCode, dom.output).toBe(0);
      expect(dom.output).toMatch(/Tests\s+2 passed/u);
    }
    const covered = await run(page, 'vitest run --coverage', 180_000);
    expect(covered.exitCode, covered.output).toBe(0);
    expect(covered.output).toContain('Coverage report from v8');
    expect(covered.output).toMatch(/Tests\s+2 passed/u);
    await expectCeiling(
      'vitest run --pool=vmThreads',
      'rifty: --experimental-vm-modules: vm.SourceTextModule is not implemented',
      'TypeError: SourceTextModule is not a constructor',
    );
    await expectCeiling(
      'vitest run --pool=vmForks',
      'rifty: --experimental-vm-modules: vm.SourceTextModule is not implemented',
      'TypeError: SourceTextModule is not a constructor',
    );

    const browserConfig = writeFile('vitest.config.ts', [
      "import { defineConfig } from 'vitest/config';",
      "import { playwright } from '@vitest/browser-playwright';",
      "export default defineConfig({ test: { include: ['src/**/*.test.ts'], browser: { enabled: true, provider: playwright(), instances: [{ browser: 'chromium' }] } } })",
    ]);
    expect(await exitOf(page, browserConfig, 30_000)).toBe(0);
    // Agents construct as in Node since ADR-0600, so playwright-core loads further: its
    // registry refuses `process.platform` 'rifty' at load (no native browser to launch).
    await expectCeiling('vitest run', 'Error: Unsupported platform: rifty');
  });
});
