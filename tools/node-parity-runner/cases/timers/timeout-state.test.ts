import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { timeoutPrograms } from './timeout-programs.ts';

// A seeded parent with no physical worker transport spawns a same-realm child.
it.each(timeoutPrograms)(
  '$name in a same-realm child',
  async ({ name, code }) => {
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
    const actual = await runInRifty(scenario);
    // Declared in runtime-js/timeout-host-order. Keep the live Node checks.
    if (name === 'timeout-state-same-delay') {
      expect(JSON.parse(expected).out).toBe('[1]\n');
      expect(JSON.parse(actual)).toEqual({ ...JSON.parse(expected), out: '[1]\n[2]\n' });
    } else if (name === 'timeout-state-inspect-console') {
      expect(expected).toContain('_idlePrev: [Timeout]');
      expect(actual).toBe(expected.replace('_idlePrev: [Timeout]', '_idlePrev: [TimersList]'));
    } else expect(actual).toBe(expected);
  },
  30_000,
);
