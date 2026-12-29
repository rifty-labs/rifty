const { f } = require('./lib.cjs');
console.log('kid', f(Number(process.argv[2])));
if (process.argv[2] === '3') process.exit(0);
