#!/usr/bin/env node
/**
 * runtime-js build, after tsup: the files a program's first use reads (ADR-0640) into `dist`, beside
 * the chunk that asks for its sibling, and their inputs on record for the notices file. The list is
 * the package's own exports of a generated file.
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, recordBundleInputs } from './third-party-notices.mjs';

const PACKAGE = 'packages/runtime-js';
const { exports } = JSON.parse(readFileSync(join(ROOT, PACKAGE, 'package.json'), 'utf8'));

const inputs = {};
for (const [subpath, source] of Object.entries(exports)) {
  if (!/\/generated\/[^/]+\.(?:wasm|js)$/.test(source)) continue;
  const output = join(PACKAGE, 'dist', subpath);
  copyFileSync(join(ROOT, PACKAGE, source), join(ROOT, output));
  inputs[output] = [join(PACKAGE, source)];
}
recordBundleInputs(join(ROOT, PACKAGE), inputs, { reset: true });
