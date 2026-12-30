/** `node --check`: in `node-options.js`, which its option has read (`internal/node-options/check-syntax.ts`). */
import { parse } from 'acorn';
import { HostFunction } from '../internal/host-function.ts';
import type { CheckedProgram } from '../internal/node-options/check-syntax.ts';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import { ModuleLoadError } from './errors.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { createPkgCache, findPackageScope } from './package-scope.ts';
import { isTypeScriptFile, nodeExtname, packageTypeOf } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';
import { cjsSyntaxError, esmSyntaxError } from './source-error.ts';

function moduleRefusal(source: string, name: string): ModuleLoadError | undefined {
  try {
    parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
    return undefined;
  } catch (error) {
    return new ModuleLoadError('SYNTAX_ERROR', name, `${name}: ${(error as Error).message}`);
  }
}

const tools = {
  HostFunction,
  refuseImportFormat,
  createPkgCache,
  findPackageScope,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
  detectJavaScriptKind,
  cjsSyntaxError,
  esmSyntaxError,
  moduleRefusal,
};

/** Settles for a program that compiles; rejects with the error as Node prints it. */
export const checkNodeSyntax = async (program: CheckedProgram, source: string): Promise<void> =>
  nodeOptionsFile().checkNodeSyntax(tools, program, source);
