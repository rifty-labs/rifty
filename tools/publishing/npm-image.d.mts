export const npmSource: string;
export const npmAsset: string;
export function buildNpmImage(): Buffer;
export function bundledModule(path: string): Record<string, unknown>;
