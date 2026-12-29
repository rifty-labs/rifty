/**
 * Net in both Node realms (capability `net`: network, server, preview), one value in the Node list
 * (ADR-0622): a child's registry route and ports, and `program`, what the owner's program core
 * reaches. A list without it has no registry route, no resident bin and no port to wait for.
 */
import { installHttpRegistry, listPorts, onRegistryChange, portsHoldLoop } from '@riftydev/net';
import { openProgramNet, realmHeld } from '@riftydev/net/internal/builtins';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  type NoCoiNetPart,
  type RunNodeEntryOptions,
  type ToolchainRequest,
  installConsole,
  noCoiChildPorts,
  readNodeProcessTerminal,
  setDefaultProcessOutputSink,
} from '@riftydev/runtime-js/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { watchPorts } from './port-watch.ts';
import { startResidentNodeEntry } from './resident-node-entry.ts';

const program = {
  installHttpRegistry,
  openProgramNet,
  realmHeld,
  startBin,
  tellPorts,
};

export type NoCoiNet = typeof program;

export const noCoiNet: NoCoiNetPart<NoCoiNet> = {
  capability: 'net',
  installRegistry: installHttpRegistry,
  portsHoldLoop,
  watchPorts: (tell) => watchPorts({ listPorts, subscribe: onRegistryChange, post: tell }),
  program,
};

/** The page shows what any program here serves, a process of one too (ADR-0706). */
function tellPorts(post: (ports: readonly number[]) => void): void {
  const children = noCoiChildPorts();
  watchPorts({
    listPorts: () => [...new Set([...listPorts(), ...children.list()])].sort((a, b) => a - b),
    subscribe(changed) {
      const own = onRegistryChange(changed);
      const theirs = children.watch(changed);
      return () => {
        own();
        theirs();
      };
    },
    post,
  });
}

async function startBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
  twinSubstitution: RunNodeEntryOptions['twinSubstitution'],
  owner: {
    onOutput(chunk: string, stream: 'stdout' | 'stderr'): void;
    saveWrites(limit: Promise<never>): Promise<void>;
  },
) {
  // What the bin prints until it listens or fails; the error carries it.
  let printed: { stdout: string; stderr: string } | null = { stdout: '', stderr: '' };
  // `main().catch(print)` catches rifty's `exit()` signal: Node's process is gone, prints nothing.
  const gone = () => readNodeProcessTerminal(riftyProcess) !== null;
  const show = (chunk: string, stream: 'stdout' | 'stderr') => {
    if (chunk === '') return;
    if (printed !== null) printed[stream] += chunk;
    owner.onOutput(chunk, stream);
  };
  // The exact bytes, as a project command's: the console fallback ends each write with a line.
  const decoder = () => new TextDecoder('utf-8', { ignoreBOM: true });
  const decoders = { stdout: decoder(), stderr: decoder() };
  const write = (stream: 'stdout' | 'stderr', bytes: Uint8Array) => {
    if (!gone()) show(decoders[stream].decode(bytes, { stream: true }), stream);
  };
  setDefaultProcessOutputSink((fd, bytes) => write(fd === 1 ? 'stdout' : 'stderr', bytes));
  const encoder = new TextEncoder();
  installConsole({
    stdout: (chunk) => write('stdout', encoder.encode(chunk)),
    stderr: (chunk) => write('stderr', encoder.encode(chunk)),
  });
  let started: Awaited<ReturnType<typeof startResidentNodeEntry>>;
  try {
    started = await startResidentNodeEntry({
      vfs: syncMirror(),
      entryPath: input.binPath,
      cwd: input.cwd,
      args: input.args,
      requestedPort: input.port,
      timeoutMs: input.startupTimeoutMs,
      twinSubstitution,
      saveWrites: owner.saveWrites,
    });
  } catch (failure) {
    show(decoders.stdout.decode(), 'stdout');
    show(decoders.stderr.decode(), 'stderr');
    const error = failure as Error;
    // As `child_process.exec`'s: the message ends with the stderr.
    if (error.name === 'SandboxResidentExitError' && printed.stderr !== '')
      error.message += `\n${printed.stderr.trimEnd()}`;
    throw Object.assign(error, printed);
  }
  printed = null;
  return {
    port: started.port,
    exited: started.exited.finally(() => {
      show(decoders.stdout.decode(), 'stdout');
      show(decoders.stderr.decode(), 'stderr');
    }),
  };
}
