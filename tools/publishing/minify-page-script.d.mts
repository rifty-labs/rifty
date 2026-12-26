import type { Plugin } from 'esbuild';

export const minifyPageScript: Plugin;
export function minifyPageScripts(source: string, path: string): Promise<string>;
