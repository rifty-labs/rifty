import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `process.setSourceMapsEnabled()` and what `sourceMapsEnabled` tells of it and of the option. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  cwd: '/project',
  setup: {
    files: {
      'project/switch.cjs': `const { sourceMapsEnabled, setSourceMapsEnabled } = process;
const shape = (name) => {
  const { get, set, value, ...rest } = Object.getOwnPropertyDescriptor(process, name);
  return JSON.stringify([typeof get, typeof set, value?.name, value?.length, rest]);
};
console.log(sourceMapsEnabled, shape('sourceMapsEnabled'), shape('setSourceMapsEnabled'));
console.log(setSourceMapsEnabled(true), process.sourceMapsEnabled);
console.log(setSourceMapsEnabled(false), process.sourceMapsEnabled);
for (const value of [1, undefined, 'true'])
  try { setSourceMapsEnabled(value); } catch (e) { console.log(e.name, e.code, e.message); }
`,
    },
  },
  code: `${RUN_NODE}
(async () => {
  // rifty's own word on it: once a program, by the option or by the call, never for \`false\`.
  const own = { show: (err) => clean(err).replace(/^(rifty: |\\(node:PID\\) \\[RIFTY_SOURCE_MAPS\\]|\\(Use \`node --trace-warnings).*\\n/gm, '') };
  await run(['switch.cjs'], own);
  await run(['--enable-source-maps', 'switch.cjs'], own);
  await run(['switch.cjs'], { ...own, env: { NODE_OPTIONS: '--enable-source-maps' } });
})();
`,
} satisfies ParityCase;
