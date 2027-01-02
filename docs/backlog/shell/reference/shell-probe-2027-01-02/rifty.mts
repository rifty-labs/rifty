// tsx rifty.mts <checkout> <cases.json>: each case = lines typed one by one into one Shell (terminal dialect) at /work
import { readFileSync } from 'node:fs';
const [, , copy, casesFile] = process.argv as string[];
const { Shell } = await import(`${copy}/packages/shell/src/index.ts`);
const { MemoryFsSync } = await import(`${copy}/packages/vfs/src/internal/index.ts`);
const tree = JSON.parse(readFileSync(new URL('./tree.json', import.meta.url), 'utf8'));
const cases: { name: string; env?: Record<string, string>; lines: string[] }[] = JSON.parse(
  readFileSync(casesFile!, 'utf8'),
);
const enc = new TextEncoder();
for (const c of cases) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/work', { recursive: true });
  for (const [k, v] of Object.entries<[string, number?] | null>(tree)) {
    const p = `/work/${k.replace(/\/$/, '')}`;
    if (v === null) fs.mkdirSync(p, { recursive: true });
    else if (v[0].startsWith('@')) fs.symlinkSync(v[0].slice(1), p);
    else fs.writeFileSync(p, enc.encode(v[0]), v[1]);
  }
  const shell = new Shell({
    cwd: '/work',
    fileSystem: fs,
    env: c.env ?? { HOME: '/work/h', PATH: '/usr/bin:/bin' },
  });
  console.log(`## ${c.name}`);
  for (const l of c.lines) {
    let r: { exitCode: number | string; stdout: string; stderr: string };
    try {
      r = await shell.run(
        l,
        process.env.TTY ? { isTTY: true, terminalInput: { raw: false, setRaw: () => {} } } : {},
      );
    } catch (e) {
      r = {
        exitCode: 'THROW',
        stdout: '',
        stderr: `${(e as Error).constructor.name}: ${(e as Error).message}\n`,
      };
    }
    console.log(`> ${l}`);
    const err =
      r.stderr === ''
        ? ''
        : `${r.stderr
            .replace(/\n$/u, '')
            .split('\n')
            .map((l: string) => `2| ${l}`)
            .join('\n')}\n`;
    process.stdout.write(`${r.stdout}${err}[${r.exitCode}]\n`);
  }
}
process.exit(0);
