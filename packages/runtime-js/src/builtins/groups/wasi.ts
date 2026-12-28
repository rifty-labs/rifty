import type { BuiltinGroup } from '@riftydev/io';
import wasi from '../wasi.ts';

export const wasiBuiltins: BuiltinGroup = { capability: 'wasi', builtins: { wasi: () => wasi } };
