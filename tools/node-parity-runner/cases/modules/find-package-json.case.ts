import type { ParityCase } from '../../src/types.ts';

/** `module.findPackageJSON(specifier, base)`: a package's own manifest for a bare name, else the nearest above the file. */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'package.json': '{"name":"app","type":"module"}',
      'node_modules/p/package.json': '{"name":"p","exports":"./x.js"}',
      'node_modules/p/x.js': '1;',
      'node_modules/p/sub/package.json': '{}',
      'node_modules/p/sub/i.js': '1;',
      'node_modules/@s/q/package.json': '{}',
      'node_modules/bare/i.js': '1;',
      'w/package.json': '{"name":"w","exports":"./x/a.js"}',
      'w/x/a.js': '1;',
      'w/x/deep/b.js': '1;',
      'own/package.json': '{}',
      'own/sub/a.js': '1;',
      'own/node_modules/p/package.json': '{}',
      'lib/package.json': '{"main":"./dist/index.js"}',
      'lib/index.js': '1;',
      'lib/dist/package.json': '{}',
      'lib/dist/index.js': '1;',
    },
    links: { 'linked.js': 'lib/index.js', linked: 'lib' },
  },
  code: `
    import module, { findPackageJSON } from 'node:module';
    import { dirname } from 'node:path';
    import { fileURLToPath } from 'node:url';
    const base = import.meta.url;
    const root = dirname(fileURLToPath(base));
    const at = (path) => new URL(path, base).href;
    const plain = (text) => String(text).replaceAll(root, '<root>');
    const ask = (...args) => {
      const label = args.map((arg) => plain(String(arg))).join(' ');
      try {
        console.log(label, '->', plain(findPackageJSON(...args)));
      } catch (error) {
        console.log(label, '->', error.name, error.code, plain(error.message).split('\\n')[0]);
      }
    };
    console.log(findPackageJSON.name, findPackageJSON.length, findPackageJSON === module.findPackageJSON);
    for (const specifier of [
      'p', 'p/sub/i.js', 'p/none', '@s/q', '@s/q/z', 'bare', 'nope', '@s/none', '@s', 'a%b/c', './w/x/a.js', './w/x/deep/b.js',
      './w/x/nope.js', './w/x', './w/x/', '/none/a.js', 'node:fs', 'fs', 'https://x.y/z', 'data:text/javascript,1',
    ])
      ask(specifier, base);
    for (const specifier of ['.', './', './own', './own/', at('./own/'), root + '/own/'])
      ask(specifier, base);
    for (const specifier of ['.', './', '..', '../', '../..', '../../', '../../w', '../../w/', '../../w/x/', 'p', 'none'])
      ask(specifier, at('./own/sub/a.js'));
    for (const specifier of ['./lib', './lib/', './lib/index', './lib/index.js?q#h', at('./lib/')]) ask(specifier, base);
    ask('./index.js', at('./lib/missing/'));
    for (const specifier of ['.env', '..x', './linked.js', './linked/index.js', './linked/', './missing/', './lib/index.js/']) ask(specifier, base);
    for (const path of ['./missing.js', './missing/', './linked.js']) ask(new URL(path, base));
    ask('./index.js', at('./lib/'));
    ask('p', at('./own/'));
    ask('none', at('./own/'));
    ask('p', at('./node_modules/p/sub/i.js'));
    ask('p', new URL(base));
    ask('w/any', at('./w/x/a.js'));
    ask('w', base);
    ask('p', root + '/w/x/a.js');
    ask('./a.js', at('./w/x/deep/b.js'));
    ask('../a.js', at('./w/x/deep/b.js'));
    ask(at('./w/x/a.js'));
    ask(new URL('./w/x/a.js', base));
    ask(root + '/w/x/a.js');
    ask('p');
    ask('./w/x/a.js');
    ask();
    ask('p', 5);
    ask('p', 'relative');
    ask(Symbol('s'), base);
  `,
};

export default c;
