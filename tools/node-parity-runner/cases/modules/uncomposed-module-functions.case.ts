/**
 * A function of a Node module the composition left out (ADR-0621 §2), `@riftydev/net`'s three: what
 * a reader sees before any call is Node's — `typeof`, `name`, `length`, own keys and their
 * attributes (a non-function key's kind aside), `[[Construct]]`, `instanceof` on a plain object, the member's descriptor, one function
 * by every way in, `util.promisify`'s result. The call, `new` and data reads throw by name in rifty:
 * no parity (`packages/io/src/absent-builtins-node.test.ts`).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'esm',
  composedWithoutNet: true,
  code: `
    import * as httpNs from 'node:http';
    import * as httpsNs from 'node:https';
    import * as netNs from 'node:net';
    import { createServer, get, request } from 'node:http';
    import { connect, Socket, Stream } from 'node:net';
    import { createRequire } from 'node:module';
    import { promisify } from 'node:util';
    const require = createRequire(import.meta.url);
    const attrs = (d) => [d.writable, d.enumerable, d.configurable, typeof d.get, typeof d.set].join('');
    const outcome = (run) => { try { return String(run()); } catch (e) { return e.constructor.name; } };
    // [[Construct]] by a trapping Proxy: no read of \`prototype\`, whose read throws in rifty.
    const ctor = (f) => outcome(() => new (new Proxy(f, { construct: () => ({}) }))() && 'ctor');
    // A non-function own key (\`prototype\`, a constant): enumerable and configurable only, its
    // kind (data in Node, a throwing accessor in rifty) is a listed difference.
    const own = (f, k) => {
      const d = Object.getOwnPropertyDescriptor(f, k);
      const fn = typeof d.value === 'function';
      return String(k) + ':' + (fn || k === 'length' || k === 'name' ? attrs(d) + (fn ? ':fn' : '')
        : [d.enumerable, d.configurable].join(''));
    };
    const shape = (f) => [f.name, f.length, ctor(f), outcome(() => ({}) instanceof f),
      Reflect.ownKeys(f).map((k) => own(f, k))];
    for (const [id, ns] of [['http', httpNs], ['https', httpsNs], ['net', netNs]]) {
      const mod = require(id);
      for (const name of Object.keys(mod)) {
        const d = Object.getOwnPropertyDescriptor(mod, name);
        // A data member's read throws in rifty: skipped as Node's is; a function's would show.
        let value;
        try {
          value = mod[name];
        } catch {
          continue;
        }
        if (typeof value !== 'function') continue;
        console.log(id + '.' + name, attrs(d), mod[name] === value, ns[name] === value,
          ns.default[name] === value, JSON.stringify(shape(value)));
      }
    }
    console.log(createServer === require('http').createServer, get === httpNs.get,
      request === require('node:http').request, connect === netNs.connect, Stream === Socket);
    const p = promisify(get);
    console.log(typeof p, p.name, p.length, typeof promisify(require('net').connect));
  `,
};

export default c;
