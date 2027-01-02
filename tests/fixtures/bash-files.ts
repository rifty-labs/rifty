import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

export const files = {
  'package.json': readFileSync(
    new URL('../registry-locks/bu-bash-files/package.json', import.meta.url),
    'utf8',
  ),
  ...registryLockFile('package-lock.json', 'bu-bash-files'),
  'setup.mjs': `
import {mkdirSync, writeFileSync, chmodSync} from 'node:fs'
for(const dir of ['scripts','.git/hooks']) mkdirSync(dir,{recursive:true})
function script(name,text,mode=0o755) {
  writeFileSync(name,text)
  chmodSync(name,mode)
}
script('scripts/build.sh', '#!/bin/bash\\nset -euo pipefail\\nsource scripts/lib.sh\\necho "$0:$BASH_SOURCE:\${1-default}" {1..2}\\n')
script('scripts/lib.sh','echo "lib:$BASH_SOURCE"\\n',0o644)
script('scripts/when.sh','#!/bin/bash\\nfor f in a.js b.ts c.md; do [[ $f == *.@(js|ts) && ! -d $f ]] && echo "$f"; done\\nif [[ -f $1 || \${#1} -gt 2+1 ]]; then echo "$OSTYPE"; fi\\n')
script('node_modules/.bin/x','#!/usr/bin/env bash\\necho "tool:$1" {a,b}\\n')
script('x.sh','#!/usr/bin/env -S bash -e\\necho "$0:$1" {1..2}\\n')
script('disabled','#!/bin/bash\\nexit 42\\n',0o644)
script('crlf','#!/bin/bash\\r\\nexit 42\\r\\n')
script('.git/hooks/pre-commit','#!/bin/bash\\necho "hook:$BASH_SOURCE" {a,b}\\nif [ -f reject ]; then exit 3; fi\\n')
`,
  'children.mjs': `
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
const run=promisify(execFile)
const output=await new Promise((resolve,reject)=>{
  const child=spawn('bash',['scripts/build.sh','two words'])
  let stdout=''
  child.stdout.on('data',b=>{stdout+=b})
  child.on('error',reject)
  child.on('close',code=>code?reject(Error(String(code))):resolve(stdout))
})
console.log(JSON.stringify([output,(await run('./x.sh',['a b'])).stdout,
  await run('./disabled').catch(e=>e.code),await run('./crlf').catch(e=>e.code)]))
`,
};

type Check = [line: string, contains?: string, status?: number];

// The pre-commit wrapper is the one written by Husky 9.1.7. Its installer needs synchronous git.
// Both tiers run the installed package's own hook code, including sh -e of the user's hook.
const installedHook = `mkdir -p .husky/_ && cp node_modules/husky/husky .husky/_/h && printf '%s' '#!/usr/bin/env sh
. "$(dirname "$0")/h"' > .husky/_/pre-commit && chmod +x .husky/_/pre-commit && git config core.hooksPath .husky/_`;

export function checks(coi: boolean): Check[] {
  return [
    ['npm install --ignore-scripts'],
    [
      'git init && git config user.name tester && git config user.email test@example.com && echo base >tracked && git add tracked && git commit -qm base',
    ],
    ['node setup.mjs'],
    ['npm run build', 'lib:scripts/lib.sh\nscripts/build.sh:scripts/build.sh:default 1 2\n'],
    ['npm run direct', 'lib:scripts/lib.sh\n./scripts/build.sh:./scripts/build.sh:default 1 2\n'],
    ['npm run tool', 'tool:package a b\n'],
    ['./scripts/when.sh package.json', 'a.js\nb.ts\nlinux-gnu\n'],
    [
      '[[ $OSTYPE == linux* && -d scripts ]] && node -p "String(process.env.OSTYPE) + 1"',
      'undefined1\n',
    ],
    ["bash -c 'echo > made; [[ a =~ b ]]'", 'Not implemented: shell.conditional-regex', 1],
    ['[[ ! -e made ]]'],
    [
      'node children.mjs',
      JSON.stringify([
        'lib:scripts/lib.sh\nscripts/build.sh:scripts/build.sh:two words 1 2\n',
        './x.sh:a b 1 2\n',
        'EACCES',
        'ENOENT',
      ]),
    ],
    [
      'echo changed >tracked && git add tracked && touch reject && git commit -qm blocked',
      'hook:.git/hooks/pre-commit a b\n',
      1,
    ],
    ['git show HEAD:tracked', 'base\n'],
    ['git show :tracked', 'changed\n'],
    ['rm reject && git commit -qm allowed', 'hook:.git/hooks/pre-commit a b\n'],
    ['git show HEAD:tracked', 'changed\n'],
    [
      'chmod -x .git/hooks/pre-commit && touch reject && echo skipped >tracked && git add tracked && git commit -qm skipped',
      'hook was ignored',
    ],
    [coi ? 'node_modules/.bin/husky' : installedHook],
    [
      'echo "bash scripts/build.sh husky" >.husky/pre-commit && echo final >tracked && git add tracked && git commit -qm husky',
      'scripts/build.sh:scripts/build.sh:husky 1 2\n',
    ],
    ['git show HEAD:tracked', 'final\n'],
  ];
}
