const { register, require: tsRequire } = require('tsx/cjs/api');
console.log('require', tsRequire('./lib/answer.ts', __filename).answer);
const unregister = register();
console.log('hooked', require('./lib/color').Color.Red);
unregister();
