import type { ParityCase } from '../../src/types.ts';

// What a server that offers STARTTLS makes at its start, and what Node refuses of the options by type.
export default {
  kind: 'http',
  code: `
    const tls = require('node:tls');
    const show = (name, make) => {
      try {
        const context = make();
        console.log(name, context.constructor.name, context instanceof tls.SecureContext, Object.keys(context).join(), typeof context.context);
      } catch (e) { console.log(name, e.name, e.code, e.message); }
    };
    show('none', () => tls.createSecureContext());
    show('null', () => tls.createSecureContext(null));
    for (const options of [undefined, false, 0, '', 5, 'x', true, [], new Map(), () => {}]) show('options ' + String(options), () => tls.createSecureContext(options));
    show('empty', () => tls.createSecureContext({}));
    show('versions', () => tls.createSecureContext({ minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3', honorCipherOrder: true }));
    show('cert', () => tls.createSecureContext({ cert: 1 }));
    show('key', () => tls.createSecureContext({ key: {} }));
    show('ciphers', () => tls.createSecureContext({ ciphers: 1 }));
    show('version', () => tls.createSecureContext({ minVersion: 'x' }));
    for (const secureProtocol of ['TLSv1_2_method', 'TLS_client_method', 'SSLv3_method', 'SSLv2_server_method', 'typo', 5])
      show('method ' + secureProtocol, () => tls.createSecureContext({ secureProtocol }));
    show('both', () => tls.createSecureContext({ secureProtocol: 'TLS_method', minVersion: 'TLSv1.2' }));
    console.log(tls.SecureContext.name, tls.SecureContext.length, tls.createSecureContext.name, tls.createSecureContext.length);
    show('called', () => tls.SecureContext());
    for (const args of [[], ['typo'], ['TLS_method', 0, 'TLSv1.2'], [undefined, 'bad'], [undefined, 0, 'x'], [undefined, 0, null, 'y'], [undefined, 4, 'TLSv1.2', 'TLSv1.3']])
      show('new ' + args.join(), () => new tls.SecureContext(...args));
  `,
} satisfies ParityCase;
