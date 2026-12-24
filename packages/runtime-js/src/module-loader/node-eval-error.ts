import { type Node as AcornNode, parse as acornParse } from 'acorn';
import { firstGuestFrame, markFatalDecorated } from '../builtins/fatal-report.ts';
import { nodeFatalReportInstalled } from '../builtins/process-lifecycle-events.ts';
import { HostFunction } from '../internal/host-function.ts';
import { stripLeadingHashbang } from './resolver-profile.ts';

/** Node's file name of a program with no file: `-e`/`-p` source, the one stdin delivers, an eval Worker's. */
export type NodeEvalName = '[eval]' | '[stdin]' | '[worker eval]';

export type NodeEvalCompiler = typeof import('./node-eval-typescript.ts');

interface AcornSyntaxFailure extends Error {
  readonly loc?: {
    readonly line: number;
    readonly column: number;
  };
  readonly pos?: number;
  readonly raisedAt?: number;
}

export function parsesAsJavaScriptScript(source: string): boolean {
  try {
    acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: false,
      allowReturnOutsideFunction: false,
      allowHashBang: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether source that is no script is an ES module broken elsewhere: V8's complaint, which Node
 * decides by (`containsModuleSyntax`), names the module syntax. The body never runs.
 */
export function isBrokenEsModule(source: string): boolean {
  try {
    new HostFunction(stripLeadingHashbang(source));
    return false;
  } catch (error) {
    return /^(?:Cannot use (?:import statement|'import\.meta') outside a module|Unexpected token 'export')$/u.test(
      (error as Error).message,
    );
  }
}

/** Undefined keeps valid JavaScript on its original synchronous path. */
export function prepareNodeEvalCompiler(source: string): Promise<NodeEvalCompiler> | undefined {
  if (parsesAsJavaScriptScript(source)) return undefined;
  return import('./node-eval-typescript.ts').catch((cause: unknown) => {
    throw new Error('TypeScript compiler chunk failed to load', { cause });
  });
}

function isAcornNode(value: unknown): value is AcornNode {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.type === 'string' &&
    typeof record.start === 'number' &&
    typeof record.end === 'number'
  );
}

function sourceOffset(source: string, line: number, column: number): number | null {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = source.indexOf('\n', offset);
    if (newline === -1) return null;
    offset = newline + 1;
  }
  return offset + column;
}

function nodeEvalThrowLocation(
  source: string,
  frameLine: number,
  frameColumn: number,
): { readonly line: number; readonly column: number } | null {
  const position = sourceOffset(source, frameLine, frameColumn);
  if (position === null) return null;
  let root: AcornNode;
  try {
    root = acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: false,
      allowReturnOutsideFunction: false,
      allowHashBang: true,
      locations: true,
    });
  } catch {
    return null;
  }
  let best: AcornNode | null = null;
  const pending: AcornNode[] = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === undefined) break;
    if (
      node.type === 'ThrowStatement' &&
      node.start <= position &&
      position < node.end &&
      (best === null || node.start > best.start)
    ) {
      best = node;
    }
    for (const value of Object.values(node as unknown as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        for (const child of value) {
          if (isAcornNode(child)) pending.push(child);
        }
      } else if (isAcornNode(value)) {
        pending.push(value);
      }
    }
  }
  const start = best?.loc?.start;
  return start === undefined || start === null ? null : { line: start.line, column: start.column };
}

function nodeEvalSyntaxPrelude(
  source: string,
  error: SyntaxError,
  name: NodeEvalName,
  compiler?: NodeEvalCompiler,
): string | null {
  let parsed: AcornSyntaxFailure | null = null;
  try {
    acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: false,
      allowReturnOutsideFunction: false,
      allowHashBang: true,
    });
  } catch (failure) {
    parsed = failure as AcornSyntaxFailure;
  }
  if (parsed === null) return null;
  let line = parsed?.loc?.line ?? 1;
  let column = parsed?.loc?.column ?? 0;
  let width = Math.max(1, (parsed?.raisedAt ?? column + 1) - (parsed?.pos ?? column));
  if (
    error.message === 'Missing initializer in const declaration' &&
    typeof parsed.pos === 'number'
  ) {
    const marker = compiler?.nodeEvalConstBindingMarker(source, parsed.pos) ?? null;
    if (marker !== null) {
      line = marker.line;
      column = marker.column;
      width = marker.width;
    }
  }
  const lineText = source.split('\n')[line - 1] ?? '';
  const explanation =
    error.message === 'Illegal return statement'
      ? 'Return statement is not allowed here\n'
      : error.message.startsWith('Unexpected token') && lineText[column] === ';'
        ? 'Expression expected\n'
        : '';
  return `${name}:${line}\n${lineText}\n${' '.repeat(column)}${'^'.repeat(width)}\n${explanation}\n`;
}

function nodeEvalStackThroughUserFrame(stack: string): string | null {
  const lines = stack.split('\n');
  const frameIndex = lines.findIndex((line) =>
    /^\s+at (?:eval \()?\[(?:eval|stdin)\]:\d+:\d+\)?$/u.test(line),
  );
  if (frameIndex === -1) return null;
  const frame = /\[(?:eval|stdin)\]:\d+:\d+/u.exec(lines[frameIndex] ?? '');
  if (frame === null) return null;
  lines[frameIndex] = `    at ${frame[0]}`;
  return lines.slice(0, frameIndex + 1).join('\n');
}

function nodeEvalFirstCallbackFrame(stack: string): string | null {
  return (
    stack
      .split('\n')
      .find((line) =>
        /^\s+at (?:[A-Za-z0-9_$.[\]<> ]+ \()?\[(?:eval|stdin)\]:\d+:\d+\)?$/u.test(line),
      ) ?? null
  );
}

function nodeEvalHasTimerWrapperFrame(stack: string): boolean {
  return stack
    .split('\n')
    .some(
      (line) =>
        /^\s+at Timeout\.(?:_onTimeout|eval \[as _onTimeout\]) \(/u.test(line) ||
        /\/builtins\/timers\.[cm]?[jt]s:\d+:\d+\)?$/u.test(line),
    );
}

/** Project the host eval frame to Node's sole claimed `[eval]` (`[stdin]`) user frame. */
export function projectNodeEvalError(
  error: unknown,
  source: string,
  origin: 'sync' | 'unhandled' | 'uncaught' = 'sync',
  compiler?: NodeEvalCompiler,
  name: NodeEvalName = '[eval]',
): unknown {
  if (!(error instanceof Error)) return error;
  // `stack` is read once. The isolate's report reads a throwing `stack` as Node
  // does (the error's own text and the hint): leave such an error to it.
  let ownStack: string | undefined;
  try {
    ownStack = error.stack;
  } catch (thrown) {
    if (nodeFatalReportInstalled()) return error;
    throw thrown;
  }
  const firstLine = (ownStack ?? `${error.name}: ${error.message}`).split('\n')[0] ?? error.message;
  if (error instanceof SyntaxError) {
    const prelude = nodeEvalSyntaxPrelude(source, error, name, compiler);
    if (prelude !== null) {
      error.stack = `${prelude}${firstLine}`;
      markFatalDecorated(error);
      return error;
    }
  }
  const stack = ownStack ?? firstLine;
  // A file's frame leads (a required module threw): the isolate's report heads it.
  if (nodeFatalReportInstalled() && !(firstGuestFrame(stack)?.includes('[eval]') ?? true))
    return error;
  const frame = /\[(?:eval|stdin)\]:(\d+):(\d+)/u.exec(stack);
  if (frame === null) return error;
  const frameLine = Number(frame[1]);
  const frameColumn = Number(frame[2]);
  const thrown = nodeEvalThrowLocation(source, frameLine, Math.max(0, frameColumn - 1));
  if (origin === 'sync' && thrown === null) {
    error.stack = nodeEvalStackThroughUserFrame(stack) ?? stack;
    return error;
  }
  markFatalDecorated(error);
  const useThrowLocation =
    thrown !== null &&
    (origin === 'sync' || (origin === 'uncaught' && nodeEvalHasTimerWrapperFrame(stack)));
  const preludeLine = useThrowLocation ? thrown.line : frameLine;
  const lineText = source.split('\n')[preludeLine - 1] ?? '';
  const caretColumn = useThrowLocation ? thrown.column : Math.max(0, frameColumn - 1);
  const callbackFrame = origin === 'uncaught' ? nodeEvalFirstCallbackFrame(stack) : null;
  error.stack =
    `${name}:${String(preludeLine)}\n${lineText}\n${' '.repeat(caretColumn)}^\n\n` +
    `${firstLine}${
      callbackFrame === null
        ? `\n    at ${name}:${String(frameLine)}:${String(frameColumn)}`
        : `\n${callbackFrame}`
    }`;
  return error;
}
