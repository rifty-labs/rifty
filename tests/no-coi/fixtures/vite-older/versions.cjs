const esbuild = require('esbuild');
const { code } = esbuild.transformSync('enum A { x = 1 } export const a: number = A.x', {
  loader: 'ts',
  minify: true,
});
console.log(esbuild.version, code);
