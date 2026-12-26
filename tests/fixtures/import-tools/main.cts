import path = require('node:path');
const { Color } = require('./lib/color') as typeof import('./lib/color');
console.log(path.extname(__filename), Color.Red, require.main === module);
