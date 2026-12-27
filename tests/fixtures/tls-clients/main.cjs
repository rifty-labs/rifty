const https = require('node:https');
const request = require('request');

const url = `${process.argv[2]}/ms`;
request({ url, json: true, strictSSL: true }, (error, response, body) => {
  console.log('request', error ? error.message : `${response.statusCode} ${body.name}`);
  const told = [];
  https
    .get(url, (res) => {
      const { socket } = res;
      told.push(socket.authorized);
      res.resume().on('end', () => {
        told.push(socket.authorized);
        console.log('https', told.join());
      });
    })
    .on('socket', (socket) => told.push(socket.authorized));
});
