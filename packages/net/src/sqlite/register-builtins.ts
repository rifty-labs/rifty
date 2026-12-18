/**
 * Side-effect module: registers `node:sqlite` at load, for a host that has no list of its own (the
 * parity runner's `kind: 'sqlite'` mode). Worker entries name `sqliteBuiltins` in theirs.
 */
import { registerBuiltins } from '@riftydev/io';
import { sqliteBuiltins } from './builtins.ts';

export function registerSqliteBuiltin(): void {
  registerBuiltins([sqliteBuiltins]);
}

registerSqliteBuiltin();
