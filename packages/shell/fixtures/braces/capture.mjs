// Records again what live bash 5 makes of the words in `bash-5.json` (its keys; empty words are
// left out): `node capture.mjs > new.json`, then `biome format`.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const words = Object.keys(
  JSON.parse(readFileSync(new URL('./bash-5.json', import.meta.url), 'utf8')),
);
const script = words.map((word) => `printf '%s\\0' ${word}; echo`).join('\n');
const { stdout, status, stderr } = spawnSync('/bin/bash', ['--norc', '-c', script], {
  cwd: '/',
  encoding: 'utf8',
  env: { LC_ALL: 'C' },
});
const lines = stdout.split('\n').slice(0, -1);
if (status !== 0 || lines.length !== words.length) throw new Error(`${status} ${stderr}`);
const made = (line) => line.split('\0').filter(Boolean).join(' ');
console.log(JSON.stringify(Object.fromEntries(words.map((word, i) => [word, made(lines[i])]))));
