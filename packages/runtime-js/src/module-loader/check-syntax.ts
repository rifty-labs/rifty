/** `node --check`: in `node-options.js`, which its option has read (`internal/node-options/check-syntax.ts`). */
import { markFatalDecorated } from '../builtins/fatal-report.ts';
import { sourceSyntax } from '../builtins/vm/scope-engine-file.ts';
import type { CheckedProgram } from '../internal/node-options/check-syntax.ts';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { createPkgCache, findPackageScope } from './package-scope.ts';
import { isTypeScriptFile, nodeExtname, packageTypeOf } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';

const tools = {
  markFatalDecorated,
  refuseImportFormat,
  createPkgCache,
  findPackageScope,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
  detectJavaScriptKind,
  sourceSyntax,
};

/** Settles for a program that compiles; rejects with the error as Node prints it. */
export const checkNodeSyntax = async (program: CheckedProgram, source: string): Promise<void> =>
  nodeOptionsFile().checkNodeSyntax(tools, program, source);
