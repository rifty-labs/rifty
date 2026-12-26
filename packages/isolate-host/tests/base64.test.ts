import { expect, it } from 'vitest';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

async function parity(code: string, memoryLimitMb?: number): Promise<void> {
  const node = await nodeEval(code);
  expect(node, node.stderr).toMatchObject({ code: 0, stderr: '', signal: null });
  const guest = await runCode(code, { memoryLimitMb });
  expect(guest.termination).toBeUndefined();
  expect(guest).toMatchObject({ exitCode: 0, stdout: node.stdout, stderr: '' });
}

it('forgiving base64, invalid tails and the separate lenient Buffer fallback', async () => {
  await parity(String.raw`
    function show(fn, ...args) {
      try { return fn(...args) }
      catch (e) { return [e.name, e.code, e.message, e instanceof DOMException, e.toString()] }
    }
    for (const s of ['', ' \n\f\r\t', 'YQ', 'YR==', ' Y\tQ\n=\f=\r', 'YWJ', 'YWJ=', 'YWJj',
      'A', 'A==', 'AAAAA', '=', '===', 'AA=', '=AAA', 'YW=J', 'YWJj=', 'AB===', 'AB==A',
      'A\vA', 'YQ\u00a0==', 'AA\0A', 'AŁAA', 'A\ud800AA', '-_8=', 'Y!WJj', '+/8=']) {
      console.log(JSON.stringify([show(atob, s), Buffer.from(s, 'base64').toString('hex'),
        Buffer.from(s, 'base64url').toString('hex')]))
    }
    for (const fn of [btoa, atob]) {
      console.log(JSON.stringify([fn.length, show(fn), show(fn, Symbol()), show(fn, undefined), show(fn, null),
        show(fn, { toString() { return fn === btoa ? atob('YQ==') : btoa('a') } })]))
    }
    for (const s of ['Ā', 'aĀ', 'aaĀ', 'aaa\ud800', '😀']) console.log(JSON.stringify(show(btoa, s)))
  `);
});

it('uses captured intrinsics even across full and partial chunks', async () => {
  await parity(`
    const raw = 'abc'.repeat(20000) + 'ÿ', text = 'YWJj'.repeat(20000) + '/w=='
    const saved = []
    function replace(obj, key) {
      saved.push([obj, key, obj[key]])
      obj[key] = () => { throw Error('unexpected ' + key) }
    }
    let result
    try {
      Object.defineProperty(Array.prototype, '256', {
        configurable: true, set() { throw Error('unexpected indexed write') }
      })
      replace(String.prototype, 'charCodeAt')
      replace(String.prototype, 'indexOf')
      replace(String.prototype, 'replace')
      replace(String, 'fromCharCode')
      replace(RegExp.prototype, 'exec')
      replace(Reflect, 'apply')
      replace(globalThis, 'Uint8Array')
      replace(globalThis, 'String')
      result = [btoa(raw) === text, atob(' ' + text) === raw, atob(text) === raw]
    } finally {
      delete Array.prototype[256]
      for (const [obj, key, value] of saved) obj[key] = value
    }
    console.log(result.join(','))
  `);
});

it('matches every byte across chunk boundaries and padding under a 32 MiB limit', async () => {
  const block = Buffer.from(Array.from({ length: 768 }, (_, i) => i));
  await parity(
    `
    const raw = ${JSON.stringify(block.toString('latin1'))}.repeat(1365)
    const text = ${JSON.stringify(block.toString('base64'))}.repeat(1365)
    for (const [suffix, tail] of [['', ''], ['ÿ', '/w=='], ['ÿÿ', '//8=']]) {
      console.log(btoa(raw + suffix) === text + tail, atob(text + tail) === raw + suffix)
    }
    try { atob(text + '!') } catch (e) { console.log(e.name) }
    try { btoa(raw + 'Ā') } catch (e) { console.log(e.name) }
  `,
    32,
  );
});
