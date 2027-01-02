/**
 * pnpm 11.5.2 over a tree rifty installed, then a new session and the next installers, by three ways;
 * after each step: rifty's record, the paths of the tree that are not as on Node, the user's edit.
 * One run a way; small packages, a stand-in for vite, no workspaces, no peers
 * (`tests/browser-unit/fixtures/pnpm-reopen.ts`).
 */
import { test } from '@playwright/test';
import {
  REOPEN,
  asNode,
  differing,
  editLoads,
  pnpmReopened,
} from '../../../../../tests/browser-unit/fixtures/pnpm-reopen.ts';

const AFTER = ['edit a package', REOPEN];
const WAYS: readonly (readonly string[])[] = [
  ['pnpm install', ...AFTER, 'pnpm install', 'npm install'],
  ['pnpm install', ...AFTER, 'npm install', 'pnpm install'],
  ['add a dependency to package.json', 'pnpm install', ...AFTER, 'npm install', 'pnpm install'],
  ['pnpm add added@1.0.0', ...AFTER, 'npm install', 'pnpm install'],
];
test('the table', async ({ page }) => {
  test.setTimeout(600_000);
  const lines = [`# guard: ${process.env.GUARD ?? 'head'}; Node ${process.version}`];
  for (const [i, steps] of WAYS.entries()) {
    const { rifty, node } = await pnpmReopened(page, `way-${i}`, steps);
    lines.push('', 'step | record | tree: paths not as on Node | the edit in a package | the rest');
    for (const [k, { step, state, health }] of rifty.entries()) {
      const native = node[k]!.state;
      const [here, there] = [state, native].map((s) => (editLoads(s) ? 'loads' : 'none'));
      const rest = (s: typeof state) => JSON.stringify({ ...asNode(s), tree: undefined });
      lines.push(
        [
          step,
          state.record,
          differing(state, native).length,
          here === there ? here : `${here}, Node: ${there}`,
          `${rest(state) === rest(native) ? 'as Node' : 'not as Node'}${health ? `; health ${(health as { disposition: string }).disposition}` : ''}`,
        ].join(' | '),
      );
    }
  }
  console.log(lines.join('\n'));
});
