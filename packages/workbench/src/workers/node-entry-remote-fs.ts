import { NotImplementedError } from '@riftydev/io';
import {
  type SyncBinaryCall,
  type SyncCall,
  type SyncRpcFsSync,
  installRemoteSyncFs,
} from '@riftydev/runtime-js/internal';
import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import { matchesBrowserTwin } from '@riftydev/shadow-registry/runtime';
import { setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { createGuestLayout } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

/** Install the guest view; return the unrooted relay used by nested sync-RPC children. */
export function installNodeEntryRemoteFs(
  call: SyncCall,
  callBinary: SyncBinaryCall,
  remoteFsRoot?: string,
  publicRoot?: string,
  originalNpm = false,
): SyncRpcFsSync {
  const relay = installRemoteSyncFs(call, callBinary);
  if (remoteFsRoot !== undefined && publicRoot !== undefined) {
    setSyncMirror(
      new ProjectTerminalFsSync(relay, createGuestLayout(publicRoot, remoteFsRoot, originalNpm)),
    );
  }
  return relay;
}

export function nodeEntryTwins(call: SyncCall): TwinSubstitutionOptions | undefined {
  const view = syncStore();
  if (!(view instanceof ProjectTerminalFsSync)) return;
  let rules: TwinSubstitutionOptions['catalogue'] | undefined;
  function catalogue() {
    rules ??= call('twin.catalogue', {}) as TwinSubstitutionOptions['catalogue'];
    return rules;
  }
  const ensureTwin = (name: string, version: string) => {
    const rule = catalogue().find((entry) => entry.twin.packageName === name);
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
  return {
    matches: matchesBrowserTwin,
    get catalogue() {
      return catalogue();
    },
    ensureTwin,
  };
}
