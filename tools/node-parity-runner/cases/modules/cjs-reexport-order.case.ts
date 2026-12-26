import type { ParityCase } from '../../src/types.ts';

// Snapshot reads reveal name discovery order even though Node sorts namespace keys.
const c: ParityCase = {
  setup: {
    files: {
      'root.cjs': `
        module.exports = { ...require('./left.cjs'), ...require('./right.cjs') };
        module.exports.root = 1;
        const reads = [];
        for (const key of Object.keys(module.exports)) {
          Object.defineProperty(module.exports, key, {
            get() {
              reads.push(key);
              if (key === 'shared') throw new Error('getter');
              return reads.length;
            }
          });
        }
        module.exports.reads = reads;
      `,
      'left.cjs': `
        module.exports = require('./shared.cjs');
        module.exports.left = 2;
      `,
      'right.cjs': `
        module.exports = require('./shared.cjs');
        module.exports.right = 3;
      `,
      'shared.cjs': `
        module.exports = { ...require('./root.cjs') };
        module.exports.shared = 4;
      `,
    },
  },
  code: `
    import('./root.cjs').then(ns => {
      console.log(ns.reads.join(','), ns.root, ns.left, ns.shared, ns.right);
      console.log(Object.keys(ns).sort().join(','), ns.default === ns['module.exports']);
    });
  `,
};

export default c;
