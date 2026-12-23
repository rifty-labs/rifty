// Vite's `native` config loader re-imports the changed `vite.config.ts` as `…?t=<now>`.
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const write = (n) =>
  writeFileSync(
    'vite.config.ts',
    `import type { UserConfig } from 'vite';
import { runs } from './shared.cjs';
const marker: string = 'marker ${n}';
console.log('config', marker, 'evaluation', runs.push(marker), /\\/vite\\.config\\.ts\\?t=\\d+$/.test(import.meta.url));
export default { define: { MARKER: marker } } satisfies UserConfig;
`,
  );
writeFileSync('shared.cjs', 'exports.runs = [];\n');
write(1);
const server = await createServer({
  configFile: './vite.config.ts',
  configLoader: 'native',
  logLevel: 'silent',
  server: { port: 5199 },
});
await server.listen();
const until = async (done) => {
  const end = Date.now() + 20_000;
  while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
};
for (const n of [1, 2, 3]) {
  if (n > 1) {
    // A restart makes a new watcher.
    await until(() => server.watcher.getWatched()[process.cwd()]?.includes('vite.config.ts'));
    write(n);
  }
  await until(() => server.config.define.MARKER === `marker ${n}`);
  console.log('server has', server.config.define.MARKER);
}
await server.close();
process.exit(0);
