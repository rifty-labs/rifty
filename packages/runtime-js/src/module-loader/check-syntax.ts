/** `node --check`: in `node-options.js`, which its option has read (`internal/node-options/check-syntax.ts`). */
import { Parser, tokTypes, tokenizer } from 'acorn';
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import type { CheckedProgram } from '../internal/node-options/check-syntax.ts';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { createPkgCache, findPackageScope } from './package-scope.ts';
import { isTypeScriptFile, nodeExtname, packageTypeOf } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import { placeOf } from './source-place.ts';

const tools = {
  Parser,
  tokTypes,
  tokenizer,
  markFatalDecorated,
  refuseImportFormat,
  createPkgCache,
  findPackageScope,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
  detectJavaScriptKind,
  placeOf,
};

/** Settles for a program that compiles; rejects with the error as Node prints it. */
export const checkNodeSyntax = async (program: CheckedProgram, source: string): Promise<void> =>
  nodeOptionsFile().checkNodeSyntax(tools, program, source);
