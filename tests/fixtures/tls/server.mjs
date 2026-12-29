// Another process: a TLS server that asks for a certificate, with two names, and an echo.
import { readFileSync } from 'node:fs';
import tls from 'node:tls';

const read = (name) => readFileSync(new URL(`./${name}.pem`, import.meta.url));
const server = tls.createServer({
  key: read('agent1-key'),
  cert: read('agent1-cert'),
  ca: read('ca2-cert'),
  requestCert: true,
  rejectUnauthorized: false,
  ALPNProtocols: ['echo/2', 'echo/1'],
});
server.addContext('second.test', { key: read('agent2-key'), cert: read('agent2-cert') });
server.on('secureConnection', (socket) => {
  const { CN } = socket.getPeerCertificate().subject ?? {};
  process.send([
    socket.servername,
    socket.alpnProtocol,
    socket.authorized,
    CN,
    socket.isSessionReused(),
  ]);
  socket
    .on('error', (error) => process.send(['error', error.code]))
    .on('close', () => process.send(['close']));
  socket.pipe(socket);
});
server.on('tlsClientError', (error) => process.send(['tlsClientError', error.code]));
process.on('message', () => server.close(() => process.exit()));
server.listen(0, () => process.send(server.address().port));
