enum Level {
  Low = 3,
}
const { Color } = require('./lib/color.ts');
console.log('registered', Level.Low as number, Color.Red, require.main === module);
