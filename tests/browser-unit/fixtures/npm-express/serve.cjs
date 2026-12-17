const express = require('express');
const app = express();
app.get('/hello', (_req, res) => res.send('hello express'));
const server = app.listen(0, '127.0.0.1', () => {
  require('node:http').get(`http://127.0.0.1:${server.address().port}/hello`, (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
    });
    res.on('end', () => {
      console.log(res.statusCode, body);
      server.close();
    });
  });
});
