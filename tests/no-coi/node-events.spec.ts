import { writeFileSync } from 'node:fs';
import {
  DECLARED,
  NOT_RUN,
  PUBLISHED,
  ROW_PROGRAMS,
  RUN,
  STACK_HEADER_PROGRAM,
  SUITE_DIR,
  declaredRows,
  inNodeProgram,
  inNodeSuite,
  masked,
  rowProgram,
  stackHeaderRows,
  suiteFiles,
} from '../../packages/isolate-host/tests/node-events-suite.ts';
import { expect, test } from './fixtures/test.ts';

// Unit E carrier, no-COI SDK host (ADR-0580): Node
// v24.16.0's own events tests (`node parallel/<file>` in one project root holding the suite) and the
// unit's events parity programs, against live Node over the same files. COI twin:
// tests/browser-unit/node-events.spec.ts; isolate: packages/isolate-host/tests/node-events-*.test.ts.

const root = process.cwd().replaceAll('\\', '/');
const SUITE_ROOT = '/ev';
const ROOT = `${SUITE_ROOT}/`;

test("node:events: Node's own tests and the unit's programs (no-COI SDK)", async ({ page }) => {
  test.setTimeout(900_000);
  const files = [...suiteFiles()].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]);
  const programs = await Promise.all(
    ROW_PROGRAMS.map(async (name) => [name, await rowProgram(name)] as const),
  );
  const extra = [
    ['stack-header', STACK_HEADER_PROGRAM],
    ...declaredRows('sdk').map(([name, row]) => [`declared-${name}`, row.code]),
  ] as const;
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, programs, run, suiteRoot }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = () =>
        createSandbox({
          storage: { persistence: 'ephemeral' }, // two sandboxes, and OPFS has one writer
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
      const sandbox = await open();
      // Commands of a sandbox share a realm, and test-event-emitter-prepend.js deletes a method.
      const own = await open();
      try {
        for (const [path, content] of files)
          await sandbox.fs.writeFile(`${suiteRoot}/${path}`, content);
        for (const [name, code] of programs) await own.fs.writeFile(`/rows/${name}.cjs`, code);
        const suite = sandbox.project({ root: suiteRoot });
        const rows = own.project({ root: '/rows' });
        const out: Record<string, { stdout: string; stderr: string; exitCode: number | null }> = {};
        for (const file of run) {
          const done = await suite.run(`node parallel/${file}`).completion;
          out[`suite:${file}`] = {
            stdout: done.stdout,
            stderr: done.stderr,
            exitCode: done.exitCode,
          };
        }
        for (const [name] of programs) {
          const done = await rows.run(`node ${name}.cjs`).completion;
          out[`row:${name}`] = {
            stdout: done.stdout,
            stderr: done.stderr,
            exitCode: done.exitCode,
          };
        }
        return out;
      } finally {
        sandbox.dispose();
        own.dispose();
      }
    },
    { root, files, programs: [...programs, ...extra], run: RUN, suiteRoot: SUITE_ROOT },
  );
  const summary = {
    equal: 0,
    declared: 0,
    notRun: Object.keys(NOT_RUN).length,
    differs: [] as string[],
  };
  for (const file of RUN) {
    const guest = observed[`suite:${file}`];
    if (guest === undefined) throw new Error(`missing ${file}`);
    const declared = DECLARED.sdk[file];
    if (declared !== undefined) {
      expect.soft(guest.exitCode, `${file}: ${declared.owner}`).not.toBe(0);
      expect.soft(guest.stderr, `${file}: ${declared.owner}`).toContain(declared.stderr);
      if (declared.stdout !== undefined)
        expect.soft(guest.stdout, `${file}: ${declared.owner}`).toContain(declared.stdout);
      summary.declared += 1;
      continue;
    }
    expect
      .soft(masked(guest, file, ROOT), file)
      .toEqual(masked(inNodeSuite(file), file, SUITE_DIR));
    const node = masked(inNodeSuite(file), file, SUITE_DIR);
    if (JSON.stringify(masked(guest, file, ROOT)) === JSON.stringify(node)) summary.equal += 1;
    else summary.differs.push(file);
  }
  for (const [name, code] of programs) {
    const guest = observed[`row:${name}`];
    const node = inNodeProgram(name, code);
    let { stdout } = node;
    for (const [row, nodes, published] of PUBLISHED) {
      if (row !== name) continue;
      expect.soft(stdout, `${name}: Node`).toContain(nodes);
      stdout = stdout.replace(nodes, published);
    }
    expect.soft({ stdout: guest?.stdout, exitCode: guest?.exitCode }, name).toEqual({
      stdout,
      exitCode: node.exitCode,
    });
  }
  // Stack header of Node's errors (ADR-0581; was declared bare until PR #487).
  {
    const guest = stackHeaderRows(observed['row:stack-header']?.stdout ?? '');
    const node = stackHeaderRows(inNodeProgram('stack-header', STACK_HEADER_PROGRAM).stdout);
    // ADR-0581's realm hook over the realm's one `kIsNodeError` (the generated `internal/errors`
    // takes it through its prelude): header, message, code and context are Node's.
    expect.soft(guest, 'stack-header: Node errors').toEqual(node);
  }
  // Declared rows (owner outside node:events): rifty's stdout pinned, Node's checked live.
  for (const [name, row] of declaredRows('sdk')) {
    const guest = observed[`row:declared-${name}`];
    expect.soft(inNodeProgram(name, row.code).stdout, `${name}: Node`).toBe(row.node);
    expect
      .soft({ stdout: guest?.stdout, exitCode: guest?.exitCode }, `${name}: ${row.owner}`)
      .toEqual({ stdout: row.rifty, exitCode: row.exitCode ?? 0 });
    if (row.stderr !== undefined)
      expect.soft(guest?.stderr, `${name}: stderr`).toContain(row.stderr);
  }
  const report = JSON.stringify({ summary, observed }, null, 2);
  writeFileSync(test.info().outputPath('node-events.json'), report);
  await test.info().attach('node-events', { body: report, contentType: 'application/json' });
});
