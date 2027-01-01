// pnpm exec tsx inst-d13.mts: `install()` of npm-client over a memory VFS. The registry here is a stand-in that throws
// the error of a key that was not sent.
import { makePackageTarball } from '../../../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { install } from '../../../../../packages/npm-client/src/installer.ts';
import {
  KeyNotSentError,
  type Packument,
  RegistryClient,
} from '../../../../../packages/npm-client/src/registry.ts';
import { MemoryVfs } from '../../../../../packages/vfs/src/index.ts';

class Registry extends RegistryClient {
  constructor(private readonly os?: string[]) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
  }
  override async getPackument(name: string): Promise<Packument> {
    if (name === 'private-dep') throw new KeyNotSentError(name, '404: the key was not sent');
    const opt = { dependencies: { 'private-dep': '1.0.0' }, ...(this.os && { os: this.os }) };
    const manifest = { name, version: '1.0.0', dist: { tarball: `https://fake.test/${name}` } };
    const versions = { '1.0.0': { ...manifest, ...(name === 'opt' && opt) } };
    return { name, 'dist-tags': { latest: '1.0.0' }, versions } as Packument;
  }
  override getTarball = (url: string) => makePackageTarball(url.split('/').at(-1)!, '1.0.0');
}

for (const os of [undefined, ['linux'], ['!win32']])
  for (const named of [undefined, ['opt']]) {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/app', { recursive: true });
    const dependencies = { plain: '1.0.0' };
    const project = { name: 'app', version: '1.0.0', dependencies };
    await vfs.writeFile(
      '/app/package.json',
      JSON.stringify({ ...project, optionalDependencies: { opt: '1.0.0' } }),
    );
    const said: string[] = [];
    const { warn } = console;
    console.warn = (text) => void said.push(`host console: ${text}`);
    const result = await install({
      ...{ vfs, cwd: '/app', registry: new Registry(os) },
      ...(named && { updateNames: named }),
      onWarning: (line) => void said.push(`warning: ${line}`),
    }).then(
      () => 'done',
      (error: Error) => `${error.name}: ${error.message}`,
    );
    console.warn = warn;
    const there = (await vfs.exists('/app/node_modules/opt')) ? 'there' : 'absent';
    console.log(
      `os ${JSON.stringify(os)}, npm install${named ? ' opt' : ''}: ${result}; opt ${there}`,
    );
    for (const line of said) console.log(`  ${line}`);
  }
