// node <this>, from the root of a checkout: of the committed lock files (`git ls-files '*lock.json'`), how many `os`,
// `cpu` and `libc` fields their `packages` entries have, and how many hold anything but strings.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '*lock.json'], { encoding: 'utf8' })
  .trim()
  .split('\n');
let locks = 0;
let fields = 0;
const odd = [];
for (const file of files) {
  let lock;
  try {
    lock = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    continue;
  }
  locks += 1;
  for (const [key, entry] of Object.entries(lock.packages ?? {}))
    for (const name of ['os', 'cpu', 'libc']) {
      const value = entry[name];
      if (value === undefined) continue;
      fields += 1;
      const list = typeof value === 'string' ? [value] : value;
      if (!Array.isArray(list) || list.some((v) => typeof v !== 'string'))
        odd.push(`${file} ${key} ${name} ${JSON.stringify(value)}`);
    }
}
console.log(
  `${files.length} files, ${locks} JSON, ${fields} os/cpu/libc fields, ${odd.length} with a non-string`,
);
for (const line of odd) console.log(`  ${line}`);
