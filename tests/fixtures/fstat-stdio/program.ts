/**
 * What `fs.fstat` says fds 1 and 2 are, by how the line connects them. One line per number:
 * the kind and mode, `=name` when it is that file. sh's pipe is a FIFO, a `spawn` one a socket.
 */
const probe = `const fs = require('node:fs');
const [result, ...names] = process.argv.slice(process.argv[1].endsWith('probe.cjs') ? 2 : 1);
const kinds = ['isFile', 'isFIFO', 'isCharacterDevice', 'isSocket', 'isDirectory'];
const describe = (s) => {
  const file = names.find((name) => fs.statSync(name).ino === Number(s.ino));
  const kind = kinds.filter((name) => s[name]()).join();
  // A tty's mode is the terminal emulator's, a file's the umask's.
  const tty = s.isCharacterDevice() && Number(s.rdev) !== 259;
  const mode = file || tty ? '' : ' ' + Number(s.mode).toString(8);
  const old = file && Number(s.size) >= 4 ? ' has its text' : '';
  return kind + mode + (file ? ' =' + file : '') + old + (Number(s.rdev) === 259 ? ' null' : '');
};
const lines = [];
(async () => {
  for (const fd of [1, 2]) {
    const callback = await new Promise((resolve, reject) =>
      fs.fstat(fd, (error, stats) => (error ? reject(error) : resolve(stats))));
    const said = [fs.fstatSync(fd), callback, fs.fstatSync(fd, { bigint: true })].map(describe);
    lines.push(fd + ' ' + (new Set(said).size === 1 ? said[0] : said.join(' / ')));
  }
})().catch((error) => lines.push(error.message))
  .finally(() => fs.writeFileSync(result, lines.join('\\n') + '\\n'));
`;
const launch = `const { spawn, spawnSync } = require('node:child_process');
const [how, stdio, ...args] = process.argv.slice(process.argv[1].endsWith('launch.cjs') ? 2 : 1);
const probe = process.env.PROBE ? ['-e', process.env.PROBE] : ['probe.cjs'];
const options = { stdio: stdio.split(',') };
if (how === 'sync') process.exitCode = spawnSync('node', [...probe, ...args], options).status;
else spawn('node', [...probe, ...args], options).on('close', (code) => { process.exitCode = code; });
`;

export const FSTAT_STDIO_FILES = {
  'probe.cjs': probe,
  'launch.cjs': launch,
  'old.txt': 'old text',
};

/** For `fstatStdioLines('eval')`. */
export const FSTAT_STDIO_ENV = {
  PROBE: 'require("./probe.cjs")',
  LAUNCH: 'require("./launch.cjs")',
};

/** Each line writes its answer to `r<index>`. */
export const fstatStdioLines = (as: 'file' | 'eval'): readonly string[] => {
  const probe = as === 'file' ? 'node probe.cjs' : 'node -e "$PROBE"';
  const launch = as === 'file' ? 'node launch.cjs' : 'node -e "$LAUNCH"';
  return [
    `${probe} r0 2> /dev/null | cat`,
    `${probe} r1 2>&1 | cat`,
    `${probe} r2 f2 > f2 2> /dev/null`,
    `${probe} r3 old.txt >> old.txt 2>&1`,
    `${probe} r4 f4 2> f4 | cat`,
    `${probe} r5 f5 g5 > f5 2> g5`,
    `${probe} r6 > /dev/null 2>&1`,
    `${probe} r7 g7 >&- 2> g7`,
    `sh -c '${probe} r8 f8 g8; true' > f8 2> g8`,
    `${launch} async ignore,inherit,inherit r9 f9 g9 > f9 2> g9`,
    `${launch} sync ignore,inherit,inherit r10 f10 g10 > f10 2> g10`,
    `${launch} async ignore,ignore,ignore r11`,
    `${launch} sync ignore,ignore,ignore r12`,
    `${launch} async ignore,pipe,pipe r13`,
    `${launch} sync ignore,pipe,inherit r14 g14 2> g14`,
  ];
};
