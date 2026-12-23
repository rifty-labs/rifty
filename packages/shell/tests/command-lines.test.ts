/**
 * Command lines against GNU bash 5 (fixtures/bash, ADR-0093): stdout, stderr, status and files as
 * bash's; what rifty lacks throws by name before anything runs, so files and output stay untouched.
 * Rows that start node or npm run on their product surfaces: `tests/e2e/shell-command-lines.spec.ts`,
 * `tests/no-coi/no-coi-shell-command-lines.spec.ts`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NotImplementedError } from '@riftydev/io';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { OPERATORS, RESERVED_WORDS } from '../src/script-syntax.ts';
import { DIFFERS, bash, bashCases, expectation, plainStderr } from './_bash-fixture.ts';

const ROOT = '/p';
const dec = new TextDecoder();

function snapshot(fs: MemoryFsSync, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = [...fs.readdirSync(rel ? `${ROOT}/${rel}` : ROOT)].sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  for (const entry of entries) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      out[`${path}/`] = '';
      Object.assign(out, snapshot(fs, path));
    } else out[path] = dec.decode(fs.readFileBytesSync(`${ROOT}/${path}`));
  }
  return out;
}

function seeded(setup: Readonly<Record<string, string>>): MemoryFsSync {
  const fs = new MemoryFsSync();
  fs.mkdirSync(ROOT, { recursive: true });
  for (const [path, body] of Object.entries(setup)) {
    fs.mkdirSync(`${ROOT}/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
    fs.writeFileSync(`${ROOT}/${path}`, new TextEncoder().encode(body));
  }
  return fs;
}

const rows = bashCases.filter(({ id }) => !id.startsWith('program-'));

describe('command lines vs bash 5', () => {
  for (const c of rows.filter(({ id }) => id.startsWith('differs-'))) {
    it(`${c.id}: declared`, async () => {
      const shell = new Shell({ cwd: ROOT, env: bash.capture.env, fileSystem: seeded(c.setup) });
      const { stdout, exitCode: exit } = await shell.run(c.command);
      expect({ stdout, exit }).toEqual(DIFFERS[c.id]);
      expect({ stdout, exit }).not.toEqual({ stdout: c.bash.stdout, exit: c.bash.exit });
    });
  }

  for (const c of rows.filter(({ id }) => !id.startsWith('differs-'))) {
    const expected = expectation(c);
    // The Workbench's way: each mutation admitted by an asynchronous host guard.
    const guard: VfsMutationGuard = async (_intents, apply) => apply();
    it.each([
      ['', undefined],
      [', behind a host guard', guard],
    ])(`${c.id}: ${expected}%s`, async (_name, mutationGuard) => {
      const fileSystem = seeded(c.setup);
      const before = snapshot(fileSystem);
      const shell = new Shell({
        cwd: ROOT,
        env: bash.capture.env,
        fileSystem,
        allowBackground: false,
        mutationGuard,
      });
      const chunks: string[] = [];
      // The capture's stdin is empty.
      const stdin = { read: async () => null };
      const run = shell.run(c.command, { stdin, onChunk: (chunk) => chunks.push(chunk) });

      if (expected === 'conform') {
        const result = await run;
        expect({
          stdout: result.stdout,
          stderr: plainStderr(result.stderr),
          exit: result.exitCode,
          files: snapshot(fileSystem),
        }).toEqual({ ...c.bash, stderr: plainStderr(c.bash.stderr) });
        return;
      }

      const error = await run.then(
        () => null,
        (thrown: unknown) => thrown,
      );
      if (expected === 'syntax-error') {
        expect(error).not.toBeInstanceOf(NotImplementedError);
        // bash's first line; bash 5.3 also names the construct the input ends in.
        const [message] = plainStderr(c.bash.stderr)
          .replace(/ from .*/u, '')
          .split('\n');
        expect((error as Error).message).toBe(`shell: ${message}`);
        expect((await shell.run('echo $?')).stdout).toBe('2\n');
      } else {
        expect(error).toBeInstanceOf(NotImplementedError);
        expect((error as NotImplementedError).feature).toBe(expected);
      }
      // Atomic: nothing ran, so nothing was written or printed.
      expect(chunks).toEqual([]);
      expect(snapshot(fileSystem)).toEqual(before);
    });
  }

  it('reserves what bash reserves', () => {
    expect([...RESERVED_WORDS].sort()).toEqual([...bash.reservedWords].sort());
  });

  it('has a row for every operator', () => {
    const commands = rows.map((c) => c.command.replaceAll('\\\n', '')).join('\n');
    // `;&` and `;;&` stand only in the `case` a line refuses.
    const missing = [...OPERATORS.bash].filter((op) => !commands.includes(op));
    expect(missing).toEqual([';&', ';;&']);
  });
});

const live = spawnSync('bash', ['--version'], { encoding: 'utf8' }).stdout ?? '';
describe.runIf(process.platform === 'linux' && live.includes('version 5.'))('live bash 5', () => {
  it('still answers as captured (status and stdout; its words differ between 5.x)', async () => {
    const answers = async (c: (typeof rows)[number]): Promise<boolean> => {
      const cwd = mkdtempSync(join(tmpdir(), 'rifty-bash-live-'));
      try {
        for (const [path, body] of Object.entries(c.setup)) {
          mkdirSync(dirname(join(cwd, path)), { recursive: true });
          writeFileSync(join(cwd, path), body);
        }
        const run = spawn('bash', ['--noprofile', '--norc', '-c', c.command], {
          cwd,
          env: { ...bash.capture.env },
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        run.stdin.end();
        let stdout = '';
        run.stdout.setEncoding('utf8').on('data', (chunk) => {
          stdout += chunk;
        });
        const [status] = await once(run, 'close');
        return status === c.bash.exit && stdout === c.bash.stdout;
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    };
    const differ: string[] = [];
    const queue = [...rows];
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let c = queue.pop(); c; c = queue.pop()) if (!(await answers(c))) differ.push(c.id);
      }),
    );
    expect(differ).toEqual([]);
  }, 30_000);
});
