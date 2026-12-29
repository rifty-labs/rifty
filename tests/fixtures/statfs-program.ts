/** Prints what `fs.statfs` says in the program and in a child of it, in bytes. */
export const STATFS_PROGRAM = `
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const bytes = (s) => ({ all: s.blocks * s.bsize, free: s.bavail * s.bsize });
const print = (error, s) =>
  console.log(JSON.stringify(error ? { name: error.name, message: error.message } : bytes(s)));
fs.promises.statfs('.').then((s) => print(null, s), print).then(() => {
  if (process.argv[2] === 'child') return;
  fs.statfs('.', (error, s) => {
    print(error, s);
    execFile(process.execPath, [__filename, 'child'], (failed, out) => process.stdout.write(failed ? String(failed) : out));
  });
});
`;

/** The three answers beside the page's own reading of the same quota. */
export function statfsAgrees(
  out: string,
  { quota = 0, usage = 0 }: StorageEstimate,
): { answers: number; quota: boolean; free: boolean } {
  const said = out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { all: number; free: number });
  // The site goes on to store: the program's reading and the page's are not of one moment.
  const near = (a: number, b: number) => Math.abs(a - b) < quota / 100;
  return {
    answers: said.length,
    quota: quota > 0 && said.every(({ all }) => near(all, quota)),
    free: said.every(({ all, free }) => free <= all && near(free, quota - usage)),
  };
}
