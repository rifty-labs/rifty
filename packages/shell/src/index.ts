/**
 * `@riftydev/shell` — minimal bash-flavoured shell for the playground terminal.
 *
 * Public API:
 *   - `Shell` — dispatcher with built-in commands; supports `registerCommand`
 *     for extension (npm, run-script, etc.).
 *   - Types for command writers / context.
 *
 * Higher-level commands (`npm install`, `npm run`) plug in via
 * `registerCommand` from the playground or test harness — keeps shell free of
 * upper-layer dependencies.
 */
export { shellCommandExitCode } from '@riftydev/io';
export { coreCommandNames } from './builtins.ts';
export { img } from './commands/img.ts';
export { mouseDemo } from './commands/mouse-demo.ts';
export { runForegroundSh } from './foreground-sh.ts';
export { ShellCommandLifecycleError } from './lifecycle-error.ts';
export {
  TerminalLineDiscipline,
  type TerminalLineDisciplineHooks,
} from './terminal-line-discipline.ts';
export {
  Shell,
  type BinExecutor,
  type RunResult,
  type ShellOptions,
} from './shell.ts';
export {
  createShellCompleter,
  shellLineHighlightSpans,
  validateShellInput,
  type CompletionDirEntry,
  type ShellCompletionDeps,
  type ShellCompletionItem,
  type ShellCompletionMode,
  type ShellCompletionResult,
  type ShellHighlightSpan,
  type ShellInputValidation,
} from './language-service.ts';
export type {
  CommandProcess,
  JobProcess,
  KillOutcome,
  ProcessRow,
  ShellProcesses,
} from './processes.ts';
export { IGNORED as SHELL_IGNORES } from './processes.ts';
export type {
  CommandContext,
  ProcessExit,
  ProcessExitSignal,
  ShellCommand,
  ShellCommandResult,
  StdinReader,
  TerminalInput,
  ForegroundSignals,
  TerminalResizeSource,
  TerminalSize,
  Writer,
  ChunkStream,
  RunOptions,
} from './types.ts';
