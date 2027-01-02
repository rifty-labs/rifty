/**
 * Where a child's output goes: a `'pipe'` its parent's program reads; an output of its parent's (`'inherit'`, 1, 2,
 * `process.stdout`); a file (an fd, a `fs.WriteStream`); another stream object (another child's stdin); nowhere.
 * Only 'pipe' takes B44's delivery (`child_process.ts`, `spawnViaSameRealm`).
 */
export const OUTPUT_KINDS = ['pipe', 'inherited', 'file', 'stream', 'ignore'] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
