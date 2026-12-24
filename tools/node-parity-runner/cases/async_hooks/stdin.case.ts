import type { ParityCase } from '../../src/types.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
// The process's input belongs to no request, whoever listens to it or lets it flow.
const c: ParityCase = {
  patchesSharedRealm: true,
  stdin: [bytes('one\n'), bytes('two\n'), bytes('three\n')],
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore() ?? '-';
    const seen = {};
    const see = (name) => { (seen[name] ??= new Set()).add(g()); };
    const input = process.stdin;
    S.run('a', () => input.on('data', () => see('data')).on('end', () => see('end')).on('close', () => { see('close'); for (const [k, v] of Object.entries(seen)) console.log(k, [...v].join()); }));
    S.run('b', () => { input.pause(); setTimeout(() => input.resume(), 20); });
  `,
};

export default c;
