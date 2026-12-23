const f = require('./f.cjs');
exports.f = f;
exports.again = require('./f.cjs') === f;
exports.os = typeof require('node:os').EOL;
exports.j = require('./d.json');
exports.res = require.resolve('./f.cjs').endsWith('/f.cjs');
exports.b = [require.resolve('os'), require.resolve('node:os')];
