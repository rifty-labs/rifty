/**
 * Side-effect module: registers `node:net`, `node:http`, `node:https` at load, for a host that
 * has no list of its own. Worker entries name `netBuiltins` (`./builtins.ts`) in theirs.
 */
import { registerBuiltins } from '@riftydev/io';
import { netBuiltins } from './builtins.ts';

export { createNetBuiltinOverrides } from './builtins.ts';

export function registerNetBuiltins(): void {
  registerBuiltins([netBuiltins]);
}

registerNetBuiltins();
