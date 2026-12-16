import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { timeoutPrograms } from './timeout-programs.ts';

// A seeded parent with no physical worker transport spawns a same-realm child.
it.each(timeoutPrograms)(
  '$name in a same-realm child',
  async ({ code }) => {
    const scenario = {
      cwd: '/project',
      stdin: [],
      setup: { files: { 'project/timer.js': code } },
      code: `
      const child = require('node:child_process').spawn('node', ['timer.js']);
      let out = '', err = '';
      child.stdout.on('data', c => { out += c; });
      child.stderr.on('data', c => { err += c; });
      child.on('close', (status, signal) => console.log(JSON.stringify({out,err,status,signal})));
    `,
    };
    const expected = await runInNode(scenario);
    expect(JSON.parse(expected)).toMatchObject({ status: 0, err: '' });
    expect(await runInRifty(scenario)).toBe(expected);
  },
  30_000,
);
