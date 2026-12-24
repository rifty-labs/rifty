import type { ParityCase } from '../../src/types.ts';

/**
 * `delete require.cache[file]` of a module that is still loading: the next require runs the file
 * again, and the first run keeps its own module object.
 */
export default {
  setup: {
    files: {
      'self.cjs': `
        globalThis.selfRuns = (globalThis.selfRuns ?? 0) + 1;
        const run = globalThis.selfRuns;
        if (run === 1) {
          delete require.cache[__filename];
          const inner = require('./self.cjs');
          module.exports = ['outer', inner, require('./self.cjs') === inner, module.loaded];
          exports.current = require.cache[__filename] === module;
        } else module.exports = { inner: run };
      `,
      // The other file of a cycle deletes the one that waits for it.
      'cycle-a.js': `
        globalThis.aRuns = (globalThis.aRuns ?? 0) + 1;
        exports.run = globalThis.aRuns;
        exports.partial = true;
        exports.b = require('./cycle-b.js');
        exports.done = true;
      `,
      'cycle-b.js': `
        const id = require.resolve('./cycle-a.js');
        const before = require('./cycle-a.js');
        const seen = Object.keys(before).join();
        delete require.cache[id];
        const again = require('./cycle-a.js');
        module.exports = { seen, same: again === before, run: again.run, keys: Object.keys(again).join() };
      `,
      'plain.js': `
        globalThis.plainRuns = (globalThis.plainRuns ?? 0) + 1;
        module.exports = { run: globalThis.plainRuns };
      `,
      // Deleted while loading, required only after.
      'later.js': `
        globalThis.laterRuns = (globalThis.laterRuns ?? 0) + 1;
        delete require.cache[__filename];
        exports.run = globalThis.laterRuns;
      `,
      'throws.js': `
        globalThis.throwRuns = (globalThis.throwRuns ?? 0) + 1;
        exports.run = globalThis.throwRuns;
        if (exports.run === 1) {
          delete require.cache[__filename];
          console.log('inner', require('./throws.js').run);
          throw new Error('outer failed');
        }
      `,
      'imported.cjs': `
        globalThis.importedRuns = (globalThis.importedRuns ?? 0) + 1;
        exports.run = globalThis.importedRuns;
        if (exports.run === 1) {
          delete require.cache[__filename];
          exports.inner = require('./imported.cjs').run;
        }
      `,
      'static.mjs': `
        import first, { run } from './static.cjs';
        export default [first, run];
      `,
      'static.cjs': `
        globalThis.staticRuns = (globalThis.staticRuns ?? 0) + 1;
        exports.run = globalThis.staticRuns;
        if (exports.run === 1) {
          delete require.cache[__filename];
          exports.inner = require('./static.cjs').run;
        }
      `,
      // The second run throws, the first one catches it and finishes.
      'inner-throws.cjs': `
        globalThis.innerRuns = (globalThis.innerRuns ?? 0) + 1;
        exports.run = globalThis.innerRuns;
        if (exports.run > 1) throw new Error('inner failed');
        delete require.cache[__filename];
        try { require('./inner-throws.cjs'); } catch (error) { exports.caught = error.message; }
      `,
      'assigned.cjs': 'exports.real = true;',
      // Two ES modules import one file: it runs once, whatever `require.cache` holds.
      'pair.mjs': `
        import * as inner from './inner-throws.cjs';
        import * as gone from './gone.cjs';
        import * as reloaded from './plain-import.cjs';
        import * as mocked from './mocked.cjs';
        export default { inner, gone, reloaded, mocked };
      `,
      'pair-2.mjs': `
        import * as inner from './inner-throws.cjs';
        import * as gone from './gone.cjs';
        import * as reloaded from './plain-import.cjs';
        import * as mocked from './mocked.cjs';
        export default { inner, gone, reloaded, mocked };
      `,
      'gone.cjs': `
        globalThis.goneRuns = (globalThis.goneRuns ?? 0) + 1;
        delete require.cache[__filename];
        exports.run = globalThis.goneRuns;
      `,
      'plain-import.cjs': `
        globalThis.plainImportRuns = (globalThis.plainImportRuns ?? 0) + 1;
        exports.run = globalThis.plainImportRuns;
      `,
      'mocked.cjs': 'exports.run = 0;',
      // Required first; its own `import()` finishes after it has loaded.
      'self-import.cjs': `
        globalThis.selfImportRuns = (globalThis.selfImportRuns ?? 0) + 1;
        exports.run = globalThis.selfImportRuns;
        exports.pending = import('./self-import.cjs');
      `,
      'self-import.mjs': "export { run } from './self-import.cjs';",
      // Loaded before the ES cycle links: its names have no value until `ring-a.mjs` gets to it.
      'ring.cjs': 'exports.run = 1;',
      'ring-a.mjs': "import './ring-b.mjs'; export { run } from './ring.cjs';",
      'ring-b.mjs': "import { run } from './ring-a.mjs'; globalThis.ringEarly = run;",
      'required.cjs': `
        globalThis.requiredRuns = (globalThis.requiredRuns ?? 0) + 1;
        exports.run = globalThis.requiredRuns;
        if (exports.run === 1) {
          delete require.cache[__filename];
          require('./required.cjs');
        }
      `,
    },
  },
  code: `
    const text = (value) => JSON.stringify(value);
    const own = (name) => require.cache[require.resolve(name)];

    console.log('self', text(require('./self.cjs')), text(require('./self.cjs')), globalThis.selfRuns);
    console.log('self', own('./self.cjs').loaded, own('./self.cjs').parent.exports[0]);

    console.log('cycle', text(require('./cycle-a.js')), globalThis.aRuns);
    console.log('cycle', text(require('./cycle-a.js')), globalThis.aRuns);

    const plain = require('./plain.js');
    delete require.cache[require.resolve('./plain.js')];
    const reloaded = require('./plain.js');
    console.log('after', plain.run, reloaded.run, reloaded === require('./plain.js'));

    console.log('later', require('./later.js').run, own('./later.js'), require('./later.js').run);

    try { require('./throws.js'); } catch (error) { console.log(error.message); }
    console.log('throws', own('./throws.js'), require('./throws.js').run);

    (async () => {
      const first = await import('./imported.cjs');
      console.log('import', text(first.default), first.run, require('./imported.cjs').run);
      console.log('import', (await import('./imported.cjs')) === first);
      console.log('static', text((await import('./static.mjs')).default), require('./static.cjs').run);
      console.log('inner throws', text((await import('./inner-throws.cjs')).default));
      require.cache[require.resolve('./assigned.cjs')] = { exports: { assigned: true } };
      console.log('assigned', text((await import('./assigned.cjs')).default));
      const reloadedFirst = await import('./plain-import.cjs');
      delete require.cache[require.resolve('./plain-import.cjs')];
      console.log('reloaded', require('./plain-import.cjs').run);
      require('./mocked.cjs');
      require.cache[require.resolve('./mocked.cjs')] = { exports: { run: 1 } };
      const one = (await import('./pair.mjs')).default;
      const two = (await import('./pair-2.mjs')).default;
      for (const name of Object.keys(one)) {
        console.log('pair', name, one[name] === two[name], text(two[name].default), two[name].run);
      }
      console.log('pair', one.reloaded === reloadedFirst);
      console.log('runs', globalThis.innerRuns, globalThis.goneRuns, globalThis.plainImportRuns);
      const pending = await require('./self-import.cjs').pending;
      delete require.cache[require.resolve('./self-import.cjs')];
      console.log('self import', pending.run, (await import('./self-import.mjs')).run, globalThis.selfImportRuns);
      require('./ring.cjs');
      console.log('ring', (await import('./ring-a.mjs')).run, globalThis.ringEarly);
      console.log('require first', require('./required.cjs').run, (await import('./required.cjs')).run);
    })();
  `,
} satisfies ParityCase;
