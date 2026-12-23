/** A package's install script as a child of the no-COI owner: the realm itself runs the program that asked for the install. */
import { loadBuiltin } from '@riftydev/io/internal/primitives';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';

interface Output {
  setEncoding(encoding: 'utf8'): void;
  on(event: 'data', listener: (text: string) => void): void;
}
/** What is used of `child_process`. */
interface ScriptChild {
  readonly stdout: Output;
  readonly stderr: Output;
  kill(signal: string): boolean;
  once(event: 'error', listener: (error: Error) => void): this;
  once(event: 'close', listener: (code: number | null, signal: string | null) => void): this;
}
type Spawn = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Readonly<Record<string, string>>;
    stdio: ['ignore', 'pipe', 'pipe'];
  },
) => ScriptChild;

export const runScriptChild: PackageScriptStarter['run'] = (line, { cwd, env, signal }) => {
  const { spawn } = loadBuiltin('child_process') as { spawn: Spawn };
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn('sh', ['-c', line], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const output = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr'] as const) {
      child[stream].setEncoding('utf8');
      child[stream].on('data', (text) => {
        output[stream] += text;
      });
    }
    const stop = () => void child.kill('SIGTERM');
    signal?.addEventListener('abort', stop, { once: true });
    const settled = () => signal?.removeEventListener('abort', stop);
    child.once('error', (error) => {
      settled();
      reject(error);
    });
    child.once('close', (code, killedBy) => {
      settled();
      resolve({ code, signal: killedBy, ...output });
    });
  });
};
