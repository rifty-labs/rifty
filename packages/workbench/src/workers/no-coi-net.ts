/**
 * Net in the no-COI owner (capability `net`: network, server, preview): what the program core
 * reaches of it, handed in by the program module's list as a value (ADR-0622). A list without it
 * has no registry route, no resident bin and no port to wait for.
 */
import { installHttpRegistry, listPorts, portsHoldLoop } from '@riftydev/net';
import { closeOwnedPorts, createNetBuiltinOverrides } from '@riftydev/net/internal/builtins';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  type RunNodeEntryOptions,
  type ToolchainRequest,
  createModuleLoaderWithBuiltinOverrides,
  installConsole,
  readNodeProcessTerminal,
  setDefaultProcessOutputSink,
} from '@riftydev/runtime-js/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { serveProgramPorts } from './no-coi-served-ports.ts';
import { startResidentNodeEntry } from './resident-node-entry.ts';

export const noCoiNet = {
  installHttpRegistry,
  listPorts,
  openProgramPorts,
  portsHoldLoop,
  serveProgramPorts,
  startBin,
};

export type NoCoiNet = typeof noCoiNet;

/** The ports of one program run in place, by its own loader: the realm may listen for others. */
function openProgramPorts() {
  const owner = Symbol('toolchain program');
  const builtins = createNetBuiltinOverrides(owner);
  type Create = typeof createModuleLoaderWithBuiltinOverrides;
  return {
    createLoader: (vfs: Parameters<Create>[0], options: Parameters<Create>[1]) =>
      createModuleLoaderWithBuiltinOverrides(vfs, options, builtins),
    holdLoop: () => portsHoldLoop(owner),
    close: () => closeOwnedPorts(owner),
  };
}

async function startBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
  twinSubstitution: RunNodeEntryOptions['twinSubstitution'],
  owner: {
    onOutput(chunk: string, stream: 'stdout' | 'stderr'): void;
    saveWrites(): Promise<void>;
  },
) {
  // What the bin prints until it listens or fails; the error carries it.
  let printed: { stdout: string; stderr: string } | null = { stdout: '', stderr: '' };
  // `main().catch(print)` catches rifty's `exit()` signal: Node's process is gone, prints nothing.
  const gone = () => printed !== null && readNodeProcessTerminal(riftyProcess) !== null;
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
  return started;
}
