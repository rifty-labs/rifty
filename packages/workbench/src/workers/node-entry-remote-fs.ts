import { NotImplementedError } from '@riftydev/io';
import {
  type SyncBinaryCall,
  type SyncCall,
  type SyncRpcFsSync,
  installRemoteSyncFs,
} from '@riftydev/runtime-js';
import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import { BROWSER_TWINS } from '@riftydev/shadow-registry/twins';
import { setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { createGuestLayout } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

/** Install the guest view; return the unrooted relay used by nested sync-RPC children. */
export function installNodeEntryRemoteFs(
  call: SyncCall,
  callBinary: SyncBinaryCall,
  remoteFsRoot?: string,
  publicRoot?: string,
): SyncRpcFsSync {
  const relay = installRemoteSyncFs(call, callBinary);
  if (remoteFsRoot !== undefined && publicRoot !== undefined) {
    setSyncMirror(new ProjectTerminalFsSync(relay, createGuestLayout(publicRoot, remoteFsRoot)));
  }
  return relay;
}

export function nodeEntryTwins(call: SyncCall): TwinSubstitutionOptions | undefined {
  const view = syncStore();
  if (!(view instanceof ProjectTerminalFsSync)) return;
  const ensureTwin = (name: string, version: string) => {
    const rule = BROWSER_TWINS.find((entry) => entry.twin.packageName === name);
    if (!rule) throw Error('unknown twin');
    try {
      const owner = call('twin.ensure', { name, version });
      if (typeof owner !== 'string') throw Error('missing-twin');
      const guest = `/.rifty/twins/${name.replace('/', '+')}@${version}/node_modules/${name}`;
      view.mountTwin(guest, owner);
      return guest;
    } catch (error) {
      throw new NotImplementedError(
        `twin-catalogue.${rule.packageName}@${version}.delivery`,
        `${name}@${version}: ${String(error)}`,
      );
    }
  };
  return { catalogue: BROWSER_TWINS, ensureTwin };
}
