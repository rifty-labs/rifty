import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChildExecutionPlan } from './node-entry-path.ts';

// Declared (backlog shell/cwd-through-link-physical-dotdot, compat shell.md ⚠️): Node resolves a
// relative entry against the physical cwd (getcwd); rifty joins it with the logical spawn cwd.
describe.runIf(process.platform === 'linux')('declared: a node entry from a linked cwd', () => {
  it('node ../up.cjs from a cwd through a link', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-entry-')));
    try {
      mkdirSync(join(root, 'real/dir'), { recursive: true });
      writeFileSync(join(root, 'real/up.cjs'), 'console.log("real")');
      writeFileSync(join(root, 'up.cjs'), 'console.log("root")');
      symlinkSync('real/dir', join(root, 'lnk'));
      const node = spawnSync(process.execPath, ['../up.cjs'], {
        cwd: join(root, 'lnk'),
        encoding: 'utf8',
      });
      expect(node.stdout).toBe('real\n');
      expect(buildChildExecutionPlan(join(root, 'lnk'), undefined, '../up.cjs').entryPath).toBe(
        join(root, 'up.cjs'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
