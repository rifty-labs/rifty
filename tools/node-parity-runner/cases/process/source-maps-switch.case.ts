import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `process.setSourceMapsEnabled()` and what `sourceMapsEnabled` tells of it and of the option. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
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
  const own = { show: (err) => clean(err).replace(/^rifty: .*\\n/gm, '') };
  await run(['switch.cjs'], own);
  await run(['--enable-source-maps', 'switch.cjs'], own);
})();
`,
} satisfies ParityCase;
