import type {
  PlaygroundScmDiff,
  PlaygroundScmSupportedChange,
} from '@riftydev/workbench/playground';
import { looksBinary } from '../glue/fs-ops.ts';

export function decodeText(label: string, bytes: Uint8Array): string {
  if (looksBinary(bytes)) throw new Error(`${label} is binary; text diff is unavailable`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8; text diff is unavailable`);
  }
}

export interface PlaygroundScmDiffPresentation {
  readonly title: string;
  readonly originalTitle: 'HEAD' | 'Index';
  readonly modifiedTitle: 'Index' | 'Working Tree';
}

/** One semantic label mapping for every staged/working SCM diff. */
export function playgroundScmDiffPresentation(
  fileName: string,
  change: PlaygroundScmSupportedChange,
  diff: PlaygroundScmDiff,
): PlaygroundScmDiffPresentation {
  const modifiedTitle = change.area === 'staged' ? 'Index' : 'Working Tree';
  const originalTitle =
    change.area === 'working' && diff.original.source === 'index' ? 'Index' : 'HEAD';
  return Object.freeze({
    title: `${fileName} ↔ ${modifiedTitle}`,
    originalTitle,
    modifiedTitle,
  });
}
