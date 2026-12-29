const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { f } = require('./lib.cjs');
describe('f', () => {
  it('big', () => assert.equal(f(2), 'big'));
  it('in a child', (done) => {
    spawn('node', ['kid.cjs', '1'], { stdio: 'ignore' }).on('close', done);
  });
});
