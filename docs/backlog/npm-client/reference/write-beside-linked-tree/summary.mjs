// node <this> [main.txt]: per part of main.txt, how many cells, and the cells whose write did not give the file.
import { readFileSync } from 'node:fs';
const file = process.argv[2] ?? new URL('./main.txt', import.meta.url).pathname;
let part = '';
const parts = new Map();
for (const line of readFileSync(file, 'utf8').split('\n')) {
  if (line.startsWith('# ')) {
    part = line.slice(2);
    parts.set(part, { cells: 0, failed: [] });
  }
  const cell = /^(outside|inside|cwd) /.test(line) && parts.get(part);
  if (!cell) continue;
  cell.cells += 1;
  const [name, result] = line.split(/: (.*)/);
  if (!result.includes('| file there')) cell.failed.push(`${name}: ${result.split(' | ')[0]}`);
}
for (const [name, { cells, failed }] of parts) {
  console.log(`${name}: ${cells} cells, the file not there in ${failed.length}`);
  const byCause = new Map();
  for (const line of failed) {
    const cause = line.includes('NotImplementedError') ? 'execSync: NotImplementedError' : line;
    byCause.set(cause, (byCause.get(cause) ?? 0) + 1);
  }
  for (const [cause, n] of byCause) console.log(`  ${n > 1 ? `${n} × ` : ''}${cause}`);
}
