import assert from 'node:assert';
import { said } from './app';

describe('box', () => {
  it('describes itself', () => assert.equal(said, 'box red 16'));
});
