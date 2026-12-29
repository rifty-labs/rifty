import type { FsSync } from '@riftydev/vfs';

/**
 * Before any command, `validate` too, Prisma 6 and 7 download native engines from binaries.prisma.sh, which
 * sends no CORS header. Only migrations run one, and the default client of 6 loads the other. Prisma's own
 * settings name files in their place; each refuses by name when it is run or loaded.
 */
const ENGINES = '/tmp/rifty-prisma-engines';

const WHY =
  'the schema engine of prisma migrate, db push, db pull and db execute is a native program';
// As the engine tells an error: a log line of JSON on stderr for a command, the first line is not read;
// JSON-RPC over stdio otherwise.
const SCHEMA_ENGINE = `#!/usr/bin/env node
// rifty's, in the place of Prisma's native schema engine.
const refusal = (command) => 'Not implemented: prisma.schema-engine.' + command + ' (${WHY})';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('schema-engine-cli rifty-refuses-its-commands');
} else if (args.includes('cli')) {
  const message = refusal(args.at(-1));
  console.error('\\n' + JSON.stringify({ level: 'ERROR', target: 'schema_engine::logger', fields: { message } }));
  process.exitCode = 1;
} else {
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    const data = { is_panic: false, message: refusal(method), meta: null, error_code: null };
    console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 4466, message: data.message, data } }));
  });
}
`;
/** Shown by the client: `addonRefusal`. */
const QUERY_ENGINE = `rifty: the default engine of Prisma Client 6 is a native library. In schema.prisma set engineType = "client" in the generator (Prisma 6.16 and later), and give PrismaClient a driver adapter (https://pris.ly/d/driver-adapters)
`;

const engines = [
  {
    name: 'schema-engine',
    text: SCHEMA_ENGINE,
    mode: 0o755,
    of: /^[67]\./,
    settings: ['PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY'],
  },
  {
    // The name the client looks for: Prisma takes an OS it does not know for this one.
    name: 'libquery_engine-debian-openssl-1.1.x.so.node',
    text: QUERY_ENGINE,
    mode: 0o644,
    of: /^6\./,
    settings: ['PRISMA_QUERY_ENGINE_LIBRARY'],
  },
] as const;

/**
 * As the program of `prisma` starts, in its process (`twin-triggers.ts` of shadow-registry finds it). On the
 * prototype of its `env`: what the program sets later wins, as dotenv from `prisma.config.ts`, which leaves
 * alone a variable that is there; and no child gets it.
 */
export function namePrismaEngines(
  fs: FsSync,
  version: string,
  env: Record<string, string | undefined>,
): void {
  const named: Record<string, unknown> = { __proto__: Object.getPrototypeOf(env) };
  for (const { name, text, mode, of, settings } of engines) {
    // A setting there is: the program's own engine.
    if (!of.test(version) || settings.some((setting) => env[setting])) continue;
    const path = `${ENGINES}/${name}`;
    fs.mkdirSync(ENGINES, { recursive: true });
    // Not through a link that stands there.
    fs.rmSync(path, { force: true });
    fs.writeFileSync(path, new TextEncoder().encode(text), mode);
    named[settings[0]] = path;
  }
  Object.setPrototypeOf(env, named);
}
