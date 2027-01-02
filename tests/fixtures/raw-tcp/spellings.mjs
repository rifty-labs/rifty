// Mail to a server of the project by its host in another spelling (C07): nodemailer looks the name up with `dns`.
import { fork } from 'node:child_process';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';

const serve = (host) =>
  new Promise((ok) => {
    const server = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      logger: false,
      onData(stream, session, done) {
        stream.resume().on('end', () => done(null, 'delivered'));
      },
    });
    server.listen(0, host, () => ok([server, server.server.address().port]));
  });

if (process.argv[2] === 'serve') {
  const [, port] = await serve(process.argv[3]);
  process.send(port);
} else {
  for (const at of [undefined, '127.0.0.1']) {
    // The server in this process, then in another.
    const [server, port] = await serve(at);
    const child = fork(new URL(import.meta.url).pathname, ['serve', ...(at ? [at] : [])]);
    const other = await new Promise((ok) => child.once('message', ok));
    for (const host of ['LOCALHOST', 'LocalHost', 'localhost.', '127.1', '0x7f.1', '2130706433'])
      for (const to of [port, other]) {
        const transport = nodemailer.createTransport({ host, port: to, ignoreTLS: true });
        await transport.sendMail({ from: 'a@own.test', to: 'b@own.test', text: 'hi' }).then(
          ({ response }) => console.log(at, host, to === port ? 'own' : 'other', response),
          ({ code, message }) =>
            console.log(at, host, to === port ? 'own' : 'other', code, message),
        );
      }
    server.close();
    child.kill();
  }
}
