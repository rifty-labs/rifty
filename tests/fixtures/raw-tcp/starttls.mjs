// What a mail client and a server without options come to: the server offers STARTTLS.
import nodemailer from 'nodemailer';
import { serve } from './server.mjs';

const { port, stop } = await serve('mail', true);
const mail = { from: 'a@own.test', to: 'b@own.test', text: 'hi' };
const send = async (options) => {
  const transport = nodemailer.createTransport({ host: 'localhost', port, ...options });
  try {
    console.log((await transport.sendMail(mail)).response);
  } catch (error) {
    console.log(error.code, error.message);
  }
};
await send({});
await send({ ignoreTLS: true });
await stop();
