import type { ParityCase } from '../../src/types.ts';
import { exitProgram, exitRoutes } from './called-off-program.ts';

export default {
  kind: 'http',
  stdin: [],
  patchesSharedRealm: true,
  cwd: '/project',
  setup: {
    files: Object.fromEntries(
      exitRoutes.map((route) => [`project/${route}.cjs`, exitProgram(route)]),
    ),
  },
  code: `
    (async () => {
      for (const route of ${JSON.stringify(exitRoutes)}) {
        const c = require('child_process').spawn('node', [route+'.cjs']);
        let stdout = '', stderr = '';
        c.stdout.on('data', b => stdout += b);
        c.stderr.on('data', b => stderr += b);
        const code = await new Promise(resolve => c.once('close', resolve));
        console.log(route, code, stdout.trim(), stderr);
      }
    })();
  `,
} satisfies ParityCase;
