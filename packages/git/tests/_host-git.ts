import { spawnSync } from 'node:child_process';
import type { TestContext } from 'vitest';

/** git 2.54 pairs some repeated lines otherwise than before, and rifty follows it. CI must have it. */
export function needsGit254({ skip }: TestContext): void {
  const { stdout } = spawnSync('git', ['version'], { encoding: 'utf8' });
  const [, major, minor] = /(\d+)\.(\d+)/.exec(stdout)?.map(Number) ?? [];
  const old = major === undefined || minor === undefined || major * 1000 + minor < 2054;
  if (!old) return;
  const why = `git 2.54 or later is needed, here is ${stdout.trim() || 'none'}`;
  if (process.env.CI) throw new Error(why);
  skip(why);
}
