/** Load-time checks against `https.Server` (Apollo's drain plugin, `ws`): a class, no http server is one. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const https = require('node:https');
    const net = require('node:net');
    const plain = http.createServer();
    console.log(typeof https.Server, https.Server.name, plain instanceof https.Server, {} instanceof https.Server);
    console.log(https.Server.prototype instanceof net.Server, https.Server.prototype instanceof http.Server);
    class Mine extends https.Server {}
    console.log(Mine.prototype instanceof https.Server, 'Server' in https);
    for (const k of ['listen', 'close', 'setTimeout', 'closeAllConnections', 'closeIdleConnections', 'ref', 'unref'])
      console.log(k, typeof https.Server.prototype[k]);
  `,
};

export default c;
