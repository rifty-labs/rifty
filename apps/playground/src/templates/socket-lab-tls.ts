/** Socket Lab's probes of TLS between programs of the project: part of `socket-lab.ts`'s `main.js`. */
export const SOCKET_LAB_TLS_PROBES = `// A shared key: TLS without a certificate.
const PSK = {
  server: { ciphers: 'PSK', pskCallback: () => Buffer.from('socket-lab') },
  client: {
    ciphers: 'PSK',
    pskCallback: () => ({ psk: Buffer.from('socket-lab'), identity: 'lab' }),
    checkServerIdentity: () => undefined,
  },
};

async function probeHttpsSurface(id) {
  const https = await import('node:https');
  const server = https.createServer(PSK.server, (req, res) => res.end('https ' + req.url));
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const body = await new Promise((resolve, reject) => {
      const options = { ...PSK.client, port: server.address().port, path: '/lab', agent: false };
      const req = https.get(options, async (res) => {
        let text = '';
        for await (const part of res) text += part;
        resolve(text);
      });
      req.on('error', reject);
    });
    return result(id, body === 'https /lab' ? 'pass' : 'fail', body);
  } finally {
    server.close();
  }
}

async function probeTlsSocket(id) {
  const tls = await import('node:tls');
  const server = tls.createServer(PSK.server, (socket) => socket.pipe(socket));
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const echo = await new Promise((resolve, reject) => {
      const socket = tls.connect({ ...PSK.client, port: server.address().port });
      socket.on('error', reject);
      socket.on('data', (data) => {
        socket.end();
        resolve(socket.getProtocol() + ' ' + data);
      });
      socket.write('echo');
    });
    return result(id, echo.endsWith(' echo') ? 'pass' : 'fail', echo);
  } finally {
    server.close();
  }
}
`;
