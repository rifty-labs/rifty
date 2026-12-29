import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

export const bashFiles = {
  'package.json': readFileSync(
    new URL('../registry-locks/bu-bash/package.json', import.meta.url),
    'utf8',
  ),
  ...registryLockFile('package-lock.json', 'bu-bash'),
  'bash.mjs': `
import { $ } from 'zx'
import { execa } from 'execa'
import crossSpawn from 'cross-spawn'
import { exec, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { promisify } from 'node:util'

const pkg = await $\`cat package.json | grep name\`
const space = 'foo bar'
await $\`mkdir /tmp/\${space}\`
const args = await $\`printf '<%s>' \${space} \${''}\`
const failure = await $({nothrow:true})\`false | true\`
const run = (flag, start = spawn, name = 'bash') => new Promise((resolve, reject) => {
  const child = start(name, [flag, 'echo "$0:$1" {1..2}', 'agent', 'two words'])
  let text = ''
  child.stdout.on('data', b => { text += b })
  child.on('error', reject)
  child.on('close', code => resolve([code, text.trim()]))
})
const shell = {shell:'/bin/bash'}
console.log(JSON.stringify([
  $.shell, pkg.stdout.trim(), statSync('/tmp/foo bar').isDirectory(), args.stdout, failure.exitCode,
  await run('-c'), await run('-lc'), await run('-c',crossSpawn,'/bin/bash'),
  (await execa('/bin/bash', ['-c', 'echo "$0" {a,b}'])).stdout,
  (await promisify(exec)('echo "$BASH" {a,b}', shell)).stdout.trim(),
  (await execa('echo "$BASH" {1..3}', shell)).stdout
]))
`,
};

// Node 24.16.0 on Linux with PATH=/usr/bin:/bin.
export const bashOutput = `${JSON.stringify([
  '/usr/bin/bash',
  '"name": "bu-bash",',
  true,
  '<foo bar><>',
  1,
  [0, 'agent:two words 1 2'],
  [0, 'agent:two words 1 2'],
  [0, 'agent:two words 1 2'],
  '/bin/bash a b',
  '/bin/bash a b',
  '/bin/bash 1 2 3',
])}\n`;
