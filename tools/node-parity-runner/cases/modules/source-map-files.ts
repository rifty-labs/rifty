import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BuildOptions, buildSync } from 'esbuild';
import ts from 'typescript';

/** A TypeScript program as `tsc --sourceMap` and esbuild write it, under `mapped/`. */
const SERVICE = `import { inspect } from 'node:util';
interface Options {
  name: string;
}
export class Service {
  private readonly name: string;
  constructor(options: Options) {
    this.name = options.name;
  }
  fail(kind?: 'cause'): never {
    if (kind === 'cause') throw new Error('outer ' + this.name, { cause: new TypeError('inner') });
    throw new RangeError('boom ' + inspect(this.name));
  }
  async later(): Promise<void> {
    await null;
    this.fail();
  }
}
`;
const MAIN = `import { Service } from './service';

type Run = () => unknown;
const service: Service = new Service({ name: 'svc' });
const cut = (text: string): string => text.split('\\n').filter((l) => !/^ +at /.test(l) || l.includes('/mapped/'))
  .map((l) => l.replace(/(file:\\/\\/)?(?:\\/[^ ()]*)?\\/mapped\\//, '$1<R>/')).join('\\n');
const show = (label: string, run: Run): void => {
  try { run(); } catch (error) {
    const { stack, cause } = error as Error;
    console.log(label, cut(stack!), cause ? cut((cause as Error).stack!) : '');
  }
};
export function start(label: string): Promise<void> {
  show(label, () => service.fail());
  show(label + ' cause', () => service.fail('cause'));
  show(label + ' nested', () => [1].map((n: number) => new Service({ name: 'n' + n }).fail()));
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = (error, trace) => error + '\\n' + trace.map((site) =>
    '  at ' + site.getFileName() + ':' + site.getLineNumber() + ':' + site.getColumnNumber()).join('\\n');
  show(label + ' own hook', () => service.fail());
  Error.prepareStackTrace = before;
  return service.later().catch((error: Error) => show(label + ' async', () => { throw error; }));
}
export { Service };
`;

function tsc(name: string, source: string): Record<string, string> {
  const { outputText, sourceMapText } = ts.transpileModule(source, {
    fileName: `../src/${name}.ts`,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      sourceMap: true,
    },
  });
  // `transpileModule` writes no paths: `tsc`'s `sources` name the file from `outDir`.
  const map = { ...JSON.parse(sourceMapText as string), sources: [`../src/${name}.ts`] };
  return { [`${name}.js`]: outputText, [`${name}.js.map`]: JSON.stringify(map) };
}

const under = (dir: string, files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [`${dir}/${name}`, text]));

function bundle(root: string, outfile: string, options: BuildOptions): Record<string, string> {
  const { outputFiles = [] } = buildSync({
    entryPoints: [join(root, 'src/main.ts')],
    outfile: join(root, outfile),
    bundle: true,
    platform: 'node',
    target: 'node24',
    write: false,
    ...options,
  });
  return Object.fromEntries(
    outputFiles.map(({ path, text }) => [path.slice(root.length + 1), text]),
  );
}

function build(): Record<string, string> {
  const root = mkdtempSync(join(tmpdir(), 'source-map-files-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/service.ts'), SERVICE);
    writeFileSync(join(root, 'src/main.ts'), MAIN);
    return {
      ...under('tsc', { ...tsc('service', SERVICE), ...tsc('main', MAIN) }),
      ...bundle(root, 'line/main.cjs', { format: 'cjs', minify: true, sourcemap: true }),
      ...bundle(root, 'inline/main.cjs', { format: 'cjs', sourcemap: 'inline' }),
      ...bundle(root, 'node_modules/built/main.js', { format: 'cjs', sourcemap: true }),
      ...bundle(root, 'esm/main.mjs', { format: 'esm', sourcemap: true }),
      ...bundle(root, 'esm-line/main.mjs', { format: 'esm', minify: true, sourcemap: true }),
      ...bundle(root, 'esm-inline/main.mjs', { format: 'esm', sourcemap: 'inline' }),
      ...bundle(root, 'node_modules/built/main.mjs', { format: 'esm', sourcemap: true }),
      ...bundle(root, 'esm-required/main.mjs', { format: 'esm', sourcemap: true }),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const sourceMapFiles: Readonly<Record<string, string>> = under('mapped', build());
