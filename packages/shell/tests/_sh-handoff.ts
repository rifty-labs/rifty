import { spawnSync } from 'node:child_process';
import type { MemoryFsSync } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { type ChildCommandFound, runShFile } from '../src/child-commands.ts';
import type { ChildCommandExit, ChildCommandIo, ChildCommandStdio } from '../src/exec-commands.ts';
import type { StdinReader } from '../src/types.ts';

export type Reading = readonly [status: number | null, stdout: string, stderr: string];

/** One open file: what one program leaves unread the next one gets. */
function fileReader(text: string): StdinReader {
  let rest = Buffer.from(text);
  return {
    read: async (_signal, length = 64 * 1024) => {
      if (rest.length === 0) return null;
      const chunk = rest.subarray(0, length);
      rest = rest.subarray(length);
      return Uint8Array.from(chunk);
    },
  };
}

async function drain(reader: StdinReader | undefined): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for (let chunk = await reader?.read(); chunk; chunk = await reader!.read()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const liveNode = (
  argv: readonly string[],
  { cwd, env }: Pick<ChildCommandStdio, 'cwd' | 'env'>,
  input: Uint8Array,
): Reading => {
  const ran = spawnSync(process.execPath, argv, { cwd, env: { ...env }, input });
  if (ran.error) throw ran.error;
  if (ran.signal !== null && ran.signal !== 'SIGTERM') throw new Error(ran.signal);
  return [ran.status, ran.stdout.toString(), ran.stderr.toString()];
};

/**
 * `sh <argv>` as the Worker of its own process runs it (node-entry-sh.ts): its programs are its
 * children, `exec` of node or a sh file is that program in its place. `run`: node, the one running this.
 */
export async function shProcess(
  fs: MemoryFsSync,
  argv: readonly string[],
  at: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly input?: string;
  },
  run = liveNode,
): Promise<Reading> {
  const options = { fileSystem: () => linkView(fs) };
  const node = async (words: readonly string[], io: ChildCommandStdio) => {
    const [code, stdout, stderr] = run(words, io, await drain(io.stdin));
    io.stdout.write(stdout);
    io.stderr.write(stderr);
    if (code === null) return { code, signal: 'SIGTERM' } as const;
    return { code, signal: null } as const;
  };
  const own = (stdio: ChildCommandStdio): ChildCommandIo => ({
    ...stdio,
    programs: ['node', 'ps', 'kill'],
    spawn: (_name, args, child, its) => start(child, args, its),
  });
  const start = async (
    found: ChildCommandFound,
    words: readonly string[],
    stdio: ChildCommandStdio,
  ): Promise<ChildCommandExit> => {
    const io = own(stdio);
    if (found.kind === 'node') return node(found.argv, { ...io, cwd: found.cwd });
    if (found.kind === 'machine' && found.name === 'node') return node(words, io);
    if (found.kind === 'program') return found.run(io);
    if (found.kind !== 'sh') throw new Error(`start: ${JSON.stringify(found)}`);
    return sh(found.argv, stdio);
  };
  const sh = async (
    words: readonly string[],
    stdio: ChildCommandStdio,
  ): Promise<ChildCommandExit> => {
    const io = own(stdio);
    const end = await runShFile(words, options, io, ([entry]) => !entry!.startsWith('-'));
    return 'code' in end ? end : start(end.program, end.argv, { ...io, ...end.at });
  };
  const out: [Buffer[], Buffer[]] = [[], []];
  const into = (chunks: Buffer[]) => ({
    write: (chunk: string | Uint8Array) => void chunks.push(Buffer.from(chunk)),
  });
  const stdio: ChildCommandStdio = {
    cwd: at.cwd,
    env: at.env,
    stdin: fileReader(at.input ?? ''),
    stdout: into(out[0]),
    stderr: into(out[1]),
  };
  const { code } = await sh(argv, stdio);
  return [code, Buffer.concat(out[0]).toString(), Buffer.concat(out[1]).toString()];
}
