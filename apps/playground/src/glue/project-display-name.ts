import type { Scratch } from './project-index.ts';

export const SCRATCH_SUFFIX = ' scratch';

/** User-facing display name for an unnamed scratch derived from its Starter. */
export function scratchDisplayName(starterLabel: string): string {
  return starterLabel + SCRATCH_SUFFIX;
}

export const REPLACE_SCRATCH = 'Replace with new scratch';

/** Same-starter edits are kept. Replacing an edited scratch needs a decision. */
export function starterAction(id: string, scratch: Scratch | null, editing: boolean): string {
  if (!scratch) return 'Start new scratch';
  if (scratch.dirty && scratch.starter === id) return 'Reopen scratch';
  if (scratch.dirty && editing) return 'Review unsaved changes';
  return REPLACE_SCRATCH;
}
