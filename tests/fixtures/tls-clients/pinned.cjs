// A program that checks the certificate itself: a throw in 'secureConnect' is nobody's to catch.
const https = require('node:https');

const [, , url, handled] = process.argv;
if (handled)
  process.on('uncaughtException', (error) =>
    console.log('uncaught', error.feature ?? error.message),
  );
const get = (name, check) =>
  new Promise((resolve) => {
    https
      .get(url, { agent: false }, (res) => {
        console.log(`${name} ${res.statusCode}`);
        res.resume().on('end', resolve);
      })
      .on('error', (error) => resolve(console.log(name, error.message)))
      .on('socket', (socket) => socket.once('secureConnect', () => check(socket)));
  });
(async () => {
  if (handled)
    await get('differs', () => {
      throw new Error('certificate differs');
    });
  await get('fingerprint', (socket) =>
    console.log('read', typeof socket.getPeerCertificate().fingerprint256),
  );
})();
