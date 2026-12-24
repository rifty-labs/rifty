/** Each file step is one commit (`times` commits), each save with new contents. */
export type Step =
  | { readonly save: string; readonly size: number; readonly times?: number }
  | { readonly mkdir: string }
  | { readonly rm: string }
  /** The disk refuses larger writes from here on; for `hold` ms after one, all above `left`. */
  | { readonly room: number; readonly hold?: number; readonly left?: number }
  /** A read of this file while the disk refuses the write of a segment or of HEAD. */
  | { readonly readAtRefusal: string; readonly of: 'segment' | 'HEAD' }
  /** The program replaces the clock and the timers with ones that never move. */
  | { readonly clock: 'stopped' | 'running' }
  /** Zeroes in the segment HEAD lists at this index. */
  | { readonly damage: number }
  /** One read outside a commit; its failure is not an error of the step. */
  | { readonly read: string };

export interface StepResult {
  /** Commits of the step after which a path was not on the disk. */
  readonly failed: number;
  readonly unsaved: number;
  /** Writes the disk refused. */
  readonly refused: number;
  /** Bytes of segments. */
  readonly written: number;
  /** Segments HEAD lists after the step. */
  readonly segments: number;
  /** The most an opening after any commit of the step would read. */
  readonly most: { readonly segments: number; readonly bytes: number };
}
