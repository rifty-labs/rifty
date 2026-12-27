const assert: typeof import('node:assert') = require('node:assert');
const config: { port: number } = { port: 1 };
try {
  assert((config.port as number) > 2);
} catch (error) {
  console.log((error as Error).message);
}
