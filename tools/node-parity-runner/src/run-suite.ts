/**
 * Walk `cases/` for `*.case.ts`, run each in Node and in rifty, diff the stdouts. Run by `cli.ts`,
 * which takes the verdict from the lines this writes to fd 3: a case shares this process.
 */
import { writeSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCase } from './run-case.ts';
import type { CaseRun, ParityCase } from './types.ts';

const here = new URL('..', import.meta.url);
// The runner's own test gives another directory.
const casesDir = process.argv[3] ? pathToFileURL(`${process.argv[3]}/`) : new URL('cases/', here);

async function walk(dir: URL): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir);
  for (const name of entries) {
    const child = new URL(
      `${name}${(await stat(fileURLToPath(new URL(name, dir)))).isDirectory() ? '/' : ''}`,
      dir,
    );
    if (child.pathname.endsWith('/')) {
      out.push(...(await walk(child)));
    } else if (name.endsWith('.case.ts')) {
      out.push(fileURLToPath(child));
    }
  }
  return out;
}

async function runOne(file: string): Promise<CaseRun> {
  const mod = (await import(pathToFileURL(file).href)) as { default?: ParityCase };
  if (!mod.default) {
    return {
      file,
      nodeStdout: '',
      riftyStdout: '',
      match: false,
      error: 'case file has no default export',
    };
  }
  return runCase(file, mod.default);
}

const allFiles = await walk(casesDir);
// Optional substring filter (dev ergonomics): `tsx cli.ts <substr>` runs only
// cases whose path contains <substr>. No arg = the full suite (CI path). Filters
// nothing on a non-match-all so a typo'd filter visibly runs 0 cases.
const filter = process.argv[2];
const files = filter ? allFiles.filter((f) => f.includes(filter)) : allFiles;
console.log(`node-parity-runner: ${files.length} case(s)${filter ? ` matching '${filter}'` : ''}`);

const report = (line: string) => writeSync(3, `${line}\n`);
report(`total ${files.length}`);

let failures = 0;
for (const file of files) {
  const rel = file.replace(`${fileURLToPath(casesDir)}`, '');
  report(`start ${rel}`);
  const result = await runOne(file);
  if (result.match) {
    console.log(`  ✓ ${rel}`);
  } else {
    failures++;
    console.log(`  ✗ ${rel}`);
    if (result.error) console.log(`    error: ${result.error}`);
    if (result.diff) {
      console.log(
        `    diff (- node${result.declared ? ', as the case declares it' : ''} / + rifty):`,
      );
      for (const line of result.diff.split('\n')) console.log(`      ${line}`);
    } else {
      console.log(`    node:   ${JSON.stringify(result.nodeStdout)}`);
      console.log(`    rifty:  ${JSON.stringify(result.riftyStdout)}`);
    }
  }
  report(result.match ? 'pass' : 'fail');
}

console.log(failures > 0 ? `${failures} case(s) failed` : 'all cases match');
process.exitCode = undefined; // a case's own
// Running the cases leaves open handles the runner doesn't own — native esbuild services used by
// the two TS transform boundaries — so without this the process never exits and CI hangs
// (observed: ~53 min orphaned `esbuild` pid before the job was killed).
process.exit();
