import type { ParityCase } from '../../src/types.ts';

/** A program's own `atob`/`btoa` (jsdom test setups write them over Buffer) reach no Buffer codec. */
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { Buffer } = require('node:buffer');
    const names = ['atob', 'btoa'];
    const own = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    const row = (label, f) => {
      let answer;
      try { answer = JSON.stringify(f()); } catch (e) { answer = e.name + ': ' + e.message; }
      console.log(label, answer);
    };
    const rows = (label) => {
      for (const encoding of ['base64', 'base64url']) {
        row(label + ' to ' + encoding, () => Buffer.from([251, 255, 104, 105]).toString(encoding));
        row(label + ' from ' + encoding, () => [...Buffer.from('+/9oaQ==', encoding)]);
      }
      row(label + ' digest', () => require('node:crypto').createHash('sha1').update('a').digest('base64'));
    };
    const replace = (atob, btoa) => {
      Object.defineProperty(globalThis, 'atob', { value: atob, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'btoa', { value: btoa, configurable: true, writable: true });
    };
    try {
      replace(
        (s) => Buffer.from(s, 'base64').toString('binary'),
        (s) => Buffer.from(s, 'binary').toString('base64'),
      );
      row('btoa over Buffer', () => btoa('{"a":1}'));
      row('atob over Buffer', () => atob('eyJhIjoxfQ=='));
      rows('over Buffer');
      replace(() => 'MOCK', () => 'MOCK');
      rows('mock');
      for (const name of names) delete globalThis[name];
      rows('deleted');
    } finally {
      names.forEach((name, i) => own[i] && Object.defineProperty(globalThis, name, own[i]));
    }
  `,
};

export default c;
