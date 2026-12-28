import { type Page, expect, test } from './fixtures/test.ts';

/**
 * ADR-0622: a no-COI composition states its capabilities once and every part carries its id. One
 * that disagrees with itself is refused by name (`no-coi-composition-error-worker.ts`, one case
 * each): before ready, where the owner knows (what a capability requires, the owner's own parts),
 * `createSandbox` rejects; at landing, where only the program and the child module know, every
 * program fails with the error while base file ops still work.
 */
const root = process.cwd().replaceAll('\\', '/');
const worker = (name: string) =>
  `/@fs${root}/tests/no-coi/fixtures/no-coi-composition-error-worker.ts?case=${name}`;
const mismatch = (capability: string, listed: boolean, realm: string, lists: string, add: string) =>
  `capability '${capability}' is ${listed ? '' : 'not '}in the composition, but ${realm} lists ${lists}: add ${add}`;

async function open(page: Page, name: string) {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, url }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: url },
      }).then(
        (sandbox: { dispose(): void }) => {
          sandbox.dispose();
          return 'opened';
        },
        (error: Error) => ({ name: error.name, message: error.message }),
      );
    },
    { root, url: worker(name) },
  );
}

for (const [name, message] of [
  ['net-needs-fetch', "capability 'net' needs 'fetch': add it to the composition"],
  ['fetch-needs-web-streams', "capability 'fetch' needs 'web-streams': add it to the composition"],
  ['git-needs-shell', "capability 'git' needs 'shell': add it to the composition"],
  // Only until the shell composes without git (goal Decisions, 2026-12-26): this row goes with the pair.
  [
    'shell-includes-git',
    "capability 'shell' in this build includes 'git': add it to the composition",
  ],
  ['owner-part-missing', mismatch('opfs', true, 'the owner', 'its absence', 'its part')],
  [
    'owner-part-unlisted',
    mismatch('opfs', false, 'the owner', 'its part', 'it to the composition'),
  ],
] as const)
  test(`before ready, ${name}: createSandbox rejects naming the capability`, async ({ page }) => {
    test.setTimeout(60_000);
    expect(await open(page, name)).toEqual({ name: 'TypeError', message });
  });

/** Every program fails with the landing's error; the sandbox opened and base file ops work. */
async function landed(page: Page, name: string) {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, url }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: url },
      });
      const failure = (error: Error) => ({ name: error.name, message: error.message });
      try {
        await sandbox.fs.writeFile(
          '/app/one.cjs',
          "require('node:fs').writeFileSync('/app/ran', '1');\n",
        );
        await sandbox.fs.writeFile('/app/node_modules/.bin/one', "import('../../one.cjs');\n");
        const runBin = await sandbox.toolchain
          .runBin({ cwd: '/app', binPath: '/app/node_modules/.bin/one', args: [] })
          .then(({ exitCode }: { exitCode: number }) => ({ exitCode }), failure);
        const again = await sandbox.toolchain
          .runBin({ cwd: '/app', binPath: '/app/node_modules/.bin/one', args: [] })
          .then(({ exitCode }: { exitCode: number }) => ({ exitCode }), failure);
        // Its refusal leaves the Worker open, as a program that did not load does.
        const startBin = await sandbox.toolchain
          .startBin({
            cwd: '/app',
            binPath: '/app/node_modules/.bin/one',
            args: [],
            port: 5173,
          })
          .then(() => 'started', failure);
        const command = await sandbox.project({ root: '/app' }).run('node one.cjs').completion;
        const evaluated = await sandbox.runtime.eval('1 + 1');
        // Base file ops.
        await sandbox.fs.writeFile('/app/kept.txt', 'kept');
        const kept = new TextDecoder().decode(await sandbox.fs.readFile('/app/kept.txt'));
        const ran = await sandbox.fs.readFile('/app/ran').then(
          () => 'ran',
          () => 'not ran',
        );
        return {
          runBin,
          again,
          startBin,
          command: { status: command.status, error: command.error && failure(command.error) },
          evaluated: { ok: evaluated.ok, error: evaluated.ok ? undefined : evaluated.error },
          kept,
          ran,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, url: worker(name) },
  );
}

for (const [name, message] of [
  ['program-absence', mismatch('zlib', true, 'the program module', 'its absence', 'its part')],
  [
    'child-neither',
    mismatch('zlib', true, 'the child module', 'neither its part nor its absence', 'its part'),
  ],
  [
    'child-not-returned',
    mismatch(
      'child-process',
      true,
      'the child module',
      'neither its part nor its absence',
      'its part',
    ),
  ],
  [
    'child-unlisted',
    mismatch('zlib', false, 'the child module', 'its part', 'it to the composition'),
  ],
  // Program and child disagree: stock owner and program, a child without zlib.
  ['child-absence', mismatch('zlib', true, 'the child module', 'its absence', 'its part')],
  // A child without net beside an owner and a program with it: that way in is closed.
  ['child-without-net', mismatch('net', true, 'the child module', 'its absence', 'its part')],
  // A child with twin preparation beside an owner without it: its `twin.prepare` way in is closed.
  [
    'child-twins',
    mismatch('native-twins', false, 'the child module', 'its part', 'it to the composition'),
  ],
] as const)
  test(`at landing, ${name}: every program fails naming the capability; base file ops work`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const result = await landed(page, name);
    const error = { name: 'TypeError', message };
    expect(result, JSON.stringify(result)).toMatchObject({
      runBin: error,
      again: error,
      startBin: error,
      command: { status: 'failed', error },
      evaluated: { ok: false, error: { name: 'TypeError', message } },
      kept: 'kept',
      ran: 'not ran',
    });
  });
