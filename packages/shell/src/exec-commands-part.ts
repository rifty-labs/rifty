/**
 * Exec without sh as a part (`./internal/exec-commands`). Not the whole of exec-commands.ts: this
 * entry's graph has its own copy of it, and `Replaced` is told by `instanceof` (ADR-0622 2026-12-28).
 */
export { createExecChildCommands } from './exec-commands.ts';
export type { ChildCommandExecutor, ExecCommandOptions } from './exec-commands.ts';
