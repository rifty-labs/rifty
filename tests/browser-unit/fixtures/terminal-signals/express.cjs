const fs = require('node:fs');
const app = require('express')();
app.get('/', (_req, res) => res.send('hello'));
const server = app.listen(4311, () => console.log('RD'));
process.on('SIGINT', () => {
  console.log('closing');
  server.close(() => {
    fs.writeFileSync('flushed.txt', 'saved');
    console.log('goodbye');
    process.exit(0);
  });
});
