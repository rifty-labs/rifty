import { syncChildCase } from '../../src/sync-child-case.ts';

const child = `
const { existsSync } = require('node:fs');
process.stdout.write(JSON.stringify([
  existsSync('marker.txt'),
  process.env.PARENT_ONLY ?? null,
  process.env.EXPLICIT_ONLY ?? null,
  Object.hasOwn(process.env, 'UNDEFINED_VALUE'),
]));
`;

export default syncChildCase(
  `
    const { execSync } = require('node:child_process');
    process.env.PARENT_ONLY = 'parent';
    process.env.REPLACED = 'parent';

    console.log(execSync('node child.js').toString());
    console.log(execSync('node child.js', {
      env: {
        PATH: process.env.PATH,
        EXPLICIT_ONLY: 'explicit',
        UNDEFINED_VALUE: undefined,
      },
    }).toString());
  `,
  {
    setup: {
      files: {
        'child.js': child,
        'marker.txt': 'present',
      },
    },
    expectedPhysicalWorkers: 3,
    expected: '[true,"parent",null,false]\n[true,null,"explicit",false]\n',
  },
);
