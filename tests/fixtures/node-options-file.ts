import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `node-options.js` (the first `node` with an option) and the `FileHandle` of `node-members.js`
 * (ADR-0640): both read by their first use only, in both modes of the host.
 */
export const OPTION_ASSETS = /\/(node-options|node-members)(?:-[\w-]+)?\.js(?:\?.*)?$/u;

/** Each prints strings: a terminal colours any other value. */
export const optionFiles: Readonly<Record<string, string>> = {
  'ok.js': 'require("fs");\nconsole.log("must not run");\n',
  'broken.js': "const http = require('http');\nconst port = ;\n",
  // As Vite and Prettier import it; a program without options.
  'plain.mjs': `
import process$1 from 'node:process';
import process2 from 'process';
import { promises, readFileSync } from 'node:fs';
import * as all from 'node:process';
console.log([process$1 === process2, all.allowedNodeEnvironmentFlags instanceof Set, typeof promises.open].join());
console.log(String((await promises.readFile('ok.js', 'utf8')) === readFileSync('ok.js', 'utf8')));
`,
  'sync.cjs': `
const { execFileSync, spawnSync } = require('node:child_process');
// Node names itself by its whole path and shows its own frames under the error.
const shown = ({ status, stdout, stderr }) =>
  console.log(String(status), String(stdout), String(stderr).replaceAll(__dirname, '').replace(/^\\S*node: /, 'node: ').split('\\nNode.js')[0].split('\\n    at ')[0].trimEnd());
shown(spawnSync(process.execPath, ['--check', 'ok.js']));
shown(spawnSync(process.execPath, ['--check', 'broken.js']));
shown(spawnSync(process.execPath, ['--bogus', 'ok.js']));
console.log(execFileSync(process.execPath, ['-p', '6 * 7'], { encoding: 'utf8' }));
`,
  'flags.cjs': `
const flags = process.allowedNodeEnvironmentFlags;
console.log([flags.size, flags.has('--no-warnings'), flags.has('--bogus'), [...flags].length].join());
`,
  'handle.cjs': `
const fs = require('node:fs');
(async () => {
  const handle = await fs.promises.open('out.txt', 'w+');
  await handle.write('hello ');
  await fs.promises.writeFile(handle, 'world');
  console.log(handle.constructor.name, String((await handle.stat()).size), (await handle.read(Buffer.alloc(5), 0, 5, 0)).buffer.toString());
  await handle.close();
  const again = await fs.promises.open('out.txt');
  console.log(await fs.promises.readFile(again, 'utf8'));
  await again.close();
  await handle.stat().catch((error) => console.log(error.code, error.syscall, error.message));
  const third = await fs.promises.open('out.txt');
  for await (const chunk of fs.createReadStream(null, { fd: third, encoding: 'utf8' })) console.log(chunk);
  await fs.promises.open('nope').catch((error) => console.log(error.message));
})();
`,
  'missing.cjs': `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const said = (run) => { try { run(); console.log('no throw'); } catch (error) { console.log(error.message); } };
said(() => process.allowedNodeEnvironmentFlags.has('--x'));
said(() => spawn('node', ['-p', '1']));
fs.promises.open('none', 'w').catch((error) => console.log(error.message, String(fs.existsSync('none'))));
`,
};

/** What Node writes to stdout and its exit code. */
export function onNode(args: readonly string[]): Promise<{ exitCode: number; stdout: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-node-options-'));
  for (const [file, source] of Object.entries(optionFiles)) writeFileSync(join(dir, file), source);
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      { cwd: dir, env: { ...process.env, FORCE_COLOR: '0' } },
      (error, stdout) => {
        rmSync(dir, { recursive: true, force: true });
        resolve({ exitCode: error === null ? 0 : Number(error.code), stdout });
      },
    );
  });
}

/** Each line of `missing.cjs`, by the file it names. */
export const missingFiles = (stdout: string): readonly (string | undefined)[] =>
  stdout
    .trimEnd()
    .split('\n')
    .map(
      (line) => /^rifty: .* could not load (node-\w+\.js) \(http.*Serve @riftydev/u.exec(line)?.[1],
    );
