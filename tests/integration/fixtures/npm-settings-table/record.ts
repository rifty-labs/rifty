/** `node tests/integration/fixtures/npm-settings-table/record.ts`: npm's readings of every row. */
import { writeFile } from 'node:fs/promises';
import { npmReader } from './npm.ts';
import { ROWS } from './rows.ts';

const npm = await npmReader();
const rows = Object.entries(ROWS);
const recorded: Record<string, string> = {};
const worker = async () => {
  for (let row = rows.shift(); row; row = rows.shift())
    recorded[row[0]] = JSON.stringify(await npm.read(row[1]));
};
await Promise.all(Array.from({ length: 6 }, worker));
await npm.close();
// Rows of one reading share its line.
const readings = [...new Set(Object.values(recorded))].sort();
const byRow = Object.keys(ROWS).map((id) => [id, readings.indexOf(recorded[id]!)]);
const text = { readings: readings.map((one) => JSON.parse(one)), rows: Object.fromEntries(byRow) };
await writeFile(new URL('recorded.json', import.meta.url), `${JSON.stringify(text, null, 1)}\n`);
