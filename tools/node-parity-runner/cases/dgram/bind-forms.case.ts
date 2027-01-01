import type { ParityCase } from '../../src/types.ts';

const REFUSED = 'error NotImplementedError Not implemented: dgram.Socket.bind (rifty has no UDP)';

/** Of the forms below, those that listen in rifty: they pass for the bind `send` and `connect` make. */
const LISTENS = [
  '(implicit, null)',
  '(implicit, null, null)',
  '(implicit, null, cb)',
  '({exclusive:true, port:0}, null)',
];

/**
 * 34 forms of `bind` on a plain socket: what Node takes for no callback, what it throws at the call. Where Node
 * listens, no one could send here: rifty refuses these by name (backlog `net/udp-between-programs`), but for
 * `LISTENS`. Other calls that listen: backlog `net/dgram-implicit-bind`.
 */
const c: ParityCase = {
  stdin: [],
  code: `
    const dgram = require('node:dgram');
    const cb = () => console.log('  callback');
    const implicit = () => ({ port: 0, exclusive: true });
    const forms = [
      ['()', []], ['(0)', [0]], ['(undefined)', [undefined]], ['(null)', [null]], ['(0, address)', [0, '127.0.0.1']],
      ['(0, cb)', [0, cb]], ['(0, address, cb)', [0, '127.0.0.1', cb]], ['(cb)', [cb]], ['(0, null)', [0, null]],
      ['(0, undefined)', [0, undefined]], ['(0, null, cb)', [0, null, cb]], ['(0, undefined, cb)', [0, undefined, cb]],
      ['(0, address, null)', [0, '127.0.0.1', null]], ['(0, address, undefined)', [0, '127.0.0.1', undefined]],
      ['(0, "", cb)', [0, '', cb]], ['(0, localhost)', [0, 'localhost']],
      ['({})', [{}]], ['({}, null)', [{}, null]], ['(null, null)', [null, null]], ['(undefined, null)', [undefined, null]],
      ['({port:0})', [{ port: 0 }]], ['({port:0}, null)', [{ port: 0 }, null]],
      ['(implicit)', [implicit()]], ['(implicit, null)', [implicit(), null]], ['(implicit, undefined)', [implicit(), undefined]],
      ['(implicit, cb)', [implicit(), cb]], ['(implicit, null, null)', [implicit(), null, null]],
      ['(implicit, null, cb)', [implicit(), null, cb]], ['(implicit, "x")', [implicit(), 'x']],
      ['({port:0, exclusive:1}, null)', [{ port: 0, exclusive: 1 }, null]],
      ['({exclusive:true, port:0}, null)', [{ exclusive: true, port: 0 }, null]],
      ['(inherited implicit, null)', [Object.create(implicit()), null]],
      ['({...implicit, address:"127.0.0.1"}, null)', [{ ...implicit(), address: '127.0.0.1' }, null]],
      ['(0, 5)', [0, 5]],
    ];
    (function next(i) {
      if (i === forms.length) return;
      const [name, args] = forms[i];
      const s = dgram.createSocket('udp4');
      let done = false;
      const end = (what) => {
        if (done) return;
        done = true;
        console.log(' ', what);
        setImmediate(() => { s.close(); next(i + 1); });
      };
      s.on('error', (e) => end('error ' + e.name + ' ' + e.message));
      s.on('listening', () => end('listening'));
      let returned;
      try { returned = s.bind(...args); }
      catch (e) { console.log(name, 'threw', e.name, e.code, e.message); s.close(); return next(i + 1); }
      console.log(name, returned === s ? 'returns the socket' : returned);
    })(0);
  `,
  // Node's callback follows its 'listening'; rifty's is never called.
  nodeDeclared: (stdout) =>
    stdout.replace(
      /^(.+) returns the socket\n {2}listening\n( {2}callback\n)?/gm,
      (_, form: string) =>
        `${form} returns the socket\n  ${LISTENS.includes(form) ? 'listening' : REFUSED}\n`,
    ),
};

export default c;
