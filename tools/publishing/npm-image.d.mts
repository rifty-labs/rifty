export const npmSource: string;
export const npmAsset: string;
export const npmEdit: { readonly file: string; readonly from: string; readonly to: string };
export function editNpm(name: string, data: Buffer): Buffer;
export function buildNpmImage(): Buffer;
export function bundledModule(path: string): Record<string, unknown>;
