import { NotImplementedError, captureEventEmitterListenerScope } from '@riftydev/io';
import { globalProcessManager } from '@riftydev/kernel';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import {
  captureInvocationEnvironment,
  captureTimerBoundary,
  clearTimersSince,
} from '@riftydev/runtime-js/internal';
import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import { needsBrowserTwin } from '@riftydev/shadow-registry/runtime';
import { browserTwinHooks } from './browser-twin-hooks.ts';

/**
 * One Node process run in place in the reused no-COI realm (project command,
 * runBin). Its terminal ends it (ADR-0445): none of its timers (an `'exit'`
 * listener's, an unref'd one) or process/stdio listeners runs afterwards.
 * Open before guest code.
 */
export interface NoCoiInvocationScope {
  clearTimers(): void;
  end(): void;
}

export function openNoCoiInvocationScope(): NoCoiInvocationScope {
  const endEnvironment = captureInvocationEnvironment();
  const timerBoundary = captureTimerBoundary();
  const priorChildren = new Set(globalProcessManager.snapshot().map((process) => process.pid));
  const listenerScopes = [
    riftyProcess,
    riftyProcess.stdin,
    riftyProcess.stdout,
    riftyProcess.stderr,
  ].map(captureEventEmitterListenerScope);
  return {
    clearTimers: () => clearTimersSince(timerBoundary),
    end() {
      endEnvironment();
      for (const retire of listenerScopes) retire();
      for (const child of globalProcessManager.snapshot()) {
        if (child.ppid === riftyProcess.pid && !priorChildren.has(child.pid))
          globalProcessManager.kill(child.pid);
      }
      clearTimersSince(timerBoundary);
    },
  };
}

export interface PreparedTwins {
  catalogue: TwinSubstitutionOptions['catalogue'];
  results: { name: string; version: string; root?: string; error?: string; retry?: () => void }[];
}

function unseen(name: string, version: string): never {
  throw new NotImplementedError(
    `twin-catalogue.${name}@${version}.missing-twin`,
    'Run npm install or start the program from the project directory.',
  );
}

// Only this launch's roots are visible to resolution, even after a warm launch in another project.
export function invocationTwins(
  source: PreparedTwins | ((name: string, version: string) => PreparedTwins),
): TwinSubstitutionOptions {
  const { catalogue, results } =
    typeof source === 'function' ? { catalogue: [], results: [] } : source;
  return {
    catalogue,
    ...browserTwinHooks,
    onMissingRule(name, version, subpath, bytes) {
      if (!needsBrowserTwin(name, subpath, bytes)) return;
      if (typeof source === 'function') {
        const ready = source(name, version);
        if (ready.catalogue.length) return invocationTwins(ready);
      }
      unseen(name, version);
    },
    ensureTwin(name, version) {
      const trigger = catalogue.find((rule) => rule.twin.packageName === name)?.packageName ?? name;
      const result = results.find((item) => item.name === name && item.version === version);
      if (!result) unseen(trigger, version);
      if (result.error) {
        result.retry?.();
        throw new NotImplementedError(
          `twin-catalogue.${trigger}@${version}.delivery`,
          `${name}@${version}: ${result.error}. Run the command again to retry.`,
        );
      }
      return result.root;
    },
  };
}
