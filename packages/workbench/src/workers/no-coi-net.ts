/**
 * Net in the no-COI owner (capability `net`: network, server, preview): what the program core
 * reaches of it, handed in by the program module's list as a value (ADR-0622). A list without it
 * has no registry route, no resident bin and no port to wait for.
 */
import {
  dispatchToPort,
  installHttpRegistry,
  listPorts,
  serveCrossRealmPreview,
} from '@riftydev/net';
import {
  type RunNodeEntryOptions,
  type ToolchainRequest,
  setDefaultProcessOutputSink,
} from '@riftydev/runtime-js/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { startResidentNodeEntry } from './resident-node-entry.ts';

export const noCoiNet = { installHttpRegistry, listPorts, startBin };

export type NoCoiNet = typeof noCoiNet;

async function startBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
  twinSubstitution: RunNodeEntryOptions['twinSubstitution'],
  saveWrites: () => Promise<void>,
) {
  // The exact bytes, as a project command's: the console fallback ends each write with a line.
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  setDefaultProcessOutputSink((fd, bytes) => {
    const type = fd === 1 ? 'stdout' : 'stderr';
    self.postMessage({ type, chunk: decoders[type].decode(bytes, { stream: true }) });
  });
  const started = await startResidentNodeEntry({
    vfs: syncMirror(),
    entryPath: input.binPath,
    cwd: input.cwd,
    args: input.args,
    requestedPort: input.port,
    twinSubstitution,
    saveWrites,
  });
  serveCrossRealmPreview(started.port, (request) => dispatchToPort(started.port, request));
  return started;
}
