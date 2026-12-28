import type { ShellChildCommandOptions } from '@riftydev/shell/child-commands';
import { NPM_CLI, NPX_CLI } from './npm-entry.ts';
import type { NpmImageMode } from './npm-image-mode.ts';

export const npxContext: NonNullable<ShellChildCommandOptions['npxContext']> = async (...args) =>
  (await import('./npm-npx.ts')).localNpxContext(...args);

interface NpmHost {
  readonly npmImageUrl?: string | undefined;
  readonly npmImageMode?: NpmImageMode | undefined;
}

/** How a child finds npm, for the host's command executor. `replace`: as files of the image. */
export function npmCommands(
  host: () => NpmHost,
): Required<Pick<ShellChildCommandOptions, 'externalNpx' | 'nodePrograms' | 'npxContext'>> {
  const original = () => !!host().npmImageUrl && host().npmImageMode !== 'fallback';
  return {
    externalNpx: original,
    npxContext,
    nodePrograms: (): Readonly<Record<string, string>> => {
      if (original()) return {};
      return host().npmImageUrl ? { npm: NPM_CLI, npx: NPX_CLI } : { npm: NPM_CLI };
    },
  };
}
