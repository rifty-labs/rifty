// Mail over TLS: begun on the open connection (STARTTLS, a mail client's and server's default), and from its start.
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';

const read = (name) => readFileSync(new URL(`./${name}.pem`, import.meta.url));
const mail = { from: 'a@own.test', to: 'b@own.test', text: 'hi' };
for (const secure of [false, true]) {
  const server = new SMTPServer({
    secure,
    key: read('agent1-key'),
    cert: read('agent1-cert'),
    authOptional: true,
    onData(stream, session, done) {
      stream.resume().on('end', () => done(null, `over ${session.tlsOptions?.standardName}`));
    },
  });
  server.on('error', () => {});
  await new Promise((ok) => server.listen(0, ok));
  const { port } = server.server.address();
  for (const tls of [{}, { ca: read('ca1-cert'), servername: 'agent1' }]) {
    const transport = nodemailer.createTransport({ host: 'localhost', port, secure, tls });
    await transport.sendMail(mail).then(
      ({ response }) => console.log(response),
      ({ code, message }) => console.log(code, message),
    );
  }
  await new Promise((ok) => server.close(ok));
}
