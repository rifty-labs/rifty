/** `node-options.js` (`tools/publishing/generate-node-options.mjs`): what reads Node's option table, and `--check`. */
import { allowedFlags } from './allowed-flags.ts';
import { checkNodeSyntax } from './check-syntax.ts';
import {
  parseNodeCommandLine,
  parseWorkerExecArgv,
  parseWorkerNodeOptions,
} from './command-line.ts';

export const nodeOptions = {
  parseNodeCommandLine,
  parseWorkerExecArgv,
  parseWorkerNodeOptions,
  allowedFlags,
  checkNodeSyntax,
};
