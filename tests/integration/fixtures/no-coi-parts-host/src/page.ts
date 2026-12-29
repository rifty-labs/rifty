/** The host's page: opens the Worker's composition, installs a package, runs a program and its child. */
import { createSandbox } from '@riftydev/sdk';

const MAIN = `const ms = require('ms');
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'process.stdout.write(String(require("ms")("2s")))']);
let told = '';
child.stdout.on('data', (chunk) => { told += chunk; });
child.on('close', (code) => {
  require('node:fs').writeFileSync('/app/seen.json', JSON.stringify({ own: ms('1s'), child: told, code }));
});
`;

Object.assign(globalThis, {
  async parts(query: string) {
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: { workerUrl: `/worker.js${query}` },
    });
    try {
      const cwd = '/app';
      const write = (path: string, text: string) => sandbox.fs.writeFile(`${cwd}/${path}`, text);
      await write('package.json', JSON.stringify({ name: 'app', dependencies: { ms: '2.0.0' } }));
      await sandbox.toolchain.install({ cwd, registryUrl: `${location.origin}/npm-registry` });
      await write('main.cjs', MAIN);
      await write('node_modules/.bin/main', "#!/usr/bin/env node\nimport('../../main.cjs');\n");
      const { exitCode } = await sandbox.toolchain.runBin({
        cwd,
        binPath: `${cwd}/node_modules/.bin/main`,
        args: [],
      });
      const seen = JSON.parse(await sandbox.fs.readFile(`${cwd}/seen.json`, 'utf8'));
      const { status, stdout, error, ...run } = await sandbox
        .project({ root: cwd })
        .run("node -p \"require('ms')('3s')\" | cat").completion;
      const command = { status, exitCode: run.exitCode, stdout, error: error?.message };
      // Nobody serves this port: with preview routing the service worker answers, without it the host.
      const preview = await fetch('/preview/5999/');
      return {
        crossOriginIsolated,
        exitCode,
        seen,
        command,
        preview: [preview.status, preview.headers.has('x-rifty-preview-error')],
      };
    } finally {
      await sandbox.dispose();
    }
  },
});
