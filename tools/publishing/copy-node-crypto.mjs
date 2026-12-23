#!/usr/bin/env node
/**
 * runtime-js build, after tsup: `node-crypto.wasm` into `dist`, beside the chunk that asks for its
 * sibling (ADR-0630), and its input on record for the notices file.
 */
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, recordBundleInputs } from './third-party-notices.mjs';

const PACKAGE = join(ROOT, 'packages/runtime-js');
const SOURCE = 'packages/runtime-js/src/node-crypto/generated/node-crypto.wasm';
const OUTPUT = 'packages/runtime-js/dist/node-crypto.wasm';

copyFileSync(join(ROOT, SOURCE), join(ROOT, OUTPUT));
recordBundleInputs(PACKAGE, { [OUTPUT]: [SOURCE] }, { reset: true });
