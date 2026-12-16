// Run each row in a fresh module. A corrupt Asyncify stack can poison later calls.
module.exports = async function overlap(css, row, file) {
  const text = (result) => Buffer.from(result.code).toString();
  const capture = async (promise) => {
    try {
      const result = await promise;
      return { code: text(result), exports: Object.keys(result.exports ?? {}).sort() };
    } catch ({ name, message, code, fileName, loc, data }) {
      return { name, message, code, fileName, loc, data };
    }
  };
  const bundle = (name, read, options) =>
    css.bundleAsync({
      filename: `${name}.css`,
      minify: true,
      resolver: { read },
      ...options,
    });
  const plain = '.plain {color: red}';
  const card = '.card {width: 3px}';
  const modules = { cssModules: { pattern: '[name]_[local]' } };
  const transform = () =>
    text(css.transform({ filename: 't.css', code: Buffer.from(card), minify: true }));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  if (row === 'reuse options') {
    const started = [];
    const options = { minify: true, ...modules, resolver: {} };
    const results = ['one', 'two', 'three'].map((name) => {
      options.filename = `${name}.css`;
      options.resolver.read = async () => `.${name}{width:1px}`;
      options.visitor = ({ addDependency }) => {
        started.push(name);
        return {
          Length(length) {
            addDependency({ type: 'file', filePath: name });
            return { ...length, value: name.length };
          },
        };
      };
      return css.bundleAsync(options).then((result) => [text(result), result.dependencies]);
    });
    return [[...started], await Promise.all(results)];
  }
  if (row === 'direct reentry') {
    return capture(
      bundle('outer', async () => text(await bundle('inner', async () => card)), modules),
    );
  }
  const first = capture(
    bundle('plain', () => {
      entered.resolve();
      return release.promise;
    }),
  );
  await entered.promise;
  const second = (read = async () => card) => capture(bundle('card', read, modules));
  let other;
  switch (row) {
    case 'visitor factory throws': {
      let returned = false;
      try {
        const result = bundle('visitor', async () => card, {
          visitor() {
            throw new RangeError('visitor failed');
          },
        });
        returned = true;
        await result;
      } catch (error) {
        other = { returned, name: error.name, message: error.message };
      }
      break;
    }
    case 'saved options': {
      const options = { filename: file, minify: true };
      const saved = await capture(css.bundleAsync(options));
      const frozen = await capture(
        css.bundleAsync(Object.freeze({ filename: file, minify: true })),
      );
      other = [saved, Object.keys(options).sort(), frozen];
      break;
    }
    case 'retained result': {
      const { code, map } = await bundle('mapped', async () => card, { sourceMap: true });
      other = [code, map].map((bytes) => [
        Buffer.isBuffer(bytes),
        bytes.byteLength === bytes.buffer.byteLength,
      ]);
      break;
    }
    case 'default read':
      other = await capture(css.bundleAsync({ filename: file, minify: true }));
      break;
    case 'same tick': {
      const next = first.then(() => second());
      release.resolve(plain);
      return [await first, await next];
    }
    case 'typed rejection':
      other = await second(async () => {
        throw Object.assign(new TypeError('not readable'), { code: 'EACCES' });
      });
      break;
    case 'first finishes first': {
      const inside = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const later = second(() => {
        inside.resolve();
        return finish.promise;
      });
      await inside.promise;
      release.resolve(plain);
      const earlier = await first;
      finish.resolve(card);
      return [earlier, await later];
    }
    case 'second finishes first':
      other = await second();
      break;
    case 'three simultaneous':
      other = await Promise.all([
        second(),
        capture(bundle('third', async () => '.third{height:1px}')),
      ]);
      break;
    case 'never settles':
      return second();
    case 'first rejects': {
      const inside = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const later = second(() => {
        inside.resolve();
        return finish.promise;
      });
      await inside.promise;
      release.reject(new Error('first failed'));
      const earlier = await first;
      finish.resolve(card);
      return [earlier, await later, await second()];
    }
    case 'read rejects':
      other = await second(() => Promise.reject(new Error('read failed')));
      break;
    case 'read throws':
      other = await second(() => {
        throw new Error('read threw');
      });
      break;
    case 'resolve rejects':
      other = await capture(
        bundle('imports', null, {
          resolver: {
            read: async () => '@import "child.css";',
            resolve: async () => {
              throw new Error('resolve failed');
            },
          },
        }),
      );
      break;
    case 'suspended resolve': {
      const resolving = Promise.withResolvers();
      const path = Promise.withResolvers();
      const imports = capture(
        bundle('imports', null, {
          resolver: {
            read: async (file) => (file === 'imports.css' ? '@import "child.css";' : card),
            resolve() {
              resolving.resolve();
              return path.promise;
            },
          },
        }),
      );
      await resolving.promise;
      release.resolve(plain);
      const earlier = await first;
      path.resolve('child.css');
      return [earlier, await imports];
    }
    case 'parse fails':
      other = await second(async () => '@import ;');
      break;
    case 'resolver transforms':
      other = await second(async () => transform());
      break;
    case 'resolver bundles':
      other = await second(async () => text(await bundle('inner', async () => card)));
      break;
    case 'visitor bundles': {
      let nested;
      css.transform({
        filename: 'v.css',
        code: Buffer.from(card),
        visitor: {
          Length() {
            nested = second();
          },
        },
      });
      other = await nested;
      break;
    }
    case 'transform':
      other = transform();
      break;
    case 'bundle':
      other = text(css.bundle({ filename: file, minify: true }));
      break;
    case 'style attribute':
      other = text(css.transformStyleAttribute({ code: Buffer.from('width: 1px'), minify: true }));
      break;
    case 'visitors': {
      const visitor = () => ({
        Length(length) {
          return { ...length, value: 7 };
        },
      });
      other = text(
        css.transform({ filename: 'v.css', code: Buffer.from(card), visitor, minify: true }),
      );
      break;
    }
    default:
      throw Error(row);
  }
  release.resolve(plain);
  return [await first, other];
};

// Run beside lightningcss@1.33.0 on Node v24.16.0 to regenerate native.json.
// Exit after writing the table because the never-settling resolver keeps a native thread alive.
if (require.main === module) {
  const fs = require('node:fs');
  (async () => {
    const table = {};
    for (const name of Object.keys(require('./native.json'))) {
      table[name] = await module.exports(require('lightningcss'), name, `${__dirname}/sync.css`);
    }
    fs.writeFileSync(`${__dirname}/native.json`, `${JSON.stringify(table, null, 2)}\n`);
    process.exit(0);
  })();
}
