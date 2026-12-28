import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/** A promise of the program's own `new Promise`, rejected and awaited by nobody, fails the test that runs. */
export default {
  setup: {
    files: {
      'project/later.js': `
const test = require('node:test');
test('later', (t, done) => { new Promise((_, reject) => setTimeout(reject, 5, new Error('later'))); });
test('goes on', () => {});`,
      'project/executor.js': `
const test = require('node:test');
test('at once', (t, done) => { new Promise((_, reject) => reject(new Error('at once'))); });
test('throws', (t, done) => { new Promise(() => { throw new TypeError('thrown'); }); });
test('no error', (t, done) => { new Promise((_, reject) => setTimeout(reject, 5, 'text')); });`,
      'project/resolvers.js': `
const test = require('node:test');
test('withResolvers', (t, done) => { const { reject } = Promise.withResolvers(); setTimeout(reject, 5, new Error('held')); });`,
      'project/awaiter.js': `
// What tsc makes of an async function for ES2015.
const test = require('node:test');
const __awaiter = function (thisArg, _arguments, P, generator) {
  function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
  return new (P || (P = Promise))(function (resolve, reject) {
    function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
    function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
    function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
    step((generator = generator.apply(thisArg, _arguments || [])).next());
  });
};
const work = () => __awaiter(void 0, void 0, void 0, function* () { yield null; throw new Error('of tsc'); });
test('forgot await', (t, done) => { work(); });`,
      'project/hooks.js': `
const { test, describe, before, beforeEach, afterEach, it } = require('node:test');
const lose = (what) => { new Promise((_, reject) => setTimeout(reject, 5, new Error(what))); return new Promise((r) => setTimeout(r, 40)); };
describe('suite', () => {
  before(() => lose('before'));
  beforeEach(() => lose('beforeEach'));
  afterEach(() => lose('afterEach'));
  it('one', () => {});
  it('two', () => {});
});
test('goes on', () => {});`,
      'project/suite.js': `
const { describe, it } = require('node:test');
const lose = (t, done) => { new Promise((_, reject) => setTimeout(reject, 5, new Error('of ' + t.name))); };
describe('outer', () => {
  it('passes', () => {});
  it('loses', lose);
  describe('inner', () => { it('loses too', lose); it('passes', async () => { await null; }); });
});`,
      'project/caught.js': `
const test = require('node:test');
const late = () => new Promise((_, reject) => setTimeout(reject, 5, new Error('caught')));
test('caught', async (t) => { await late().catch(() => {}); await t.assert.rejects(late(), /caught/); try { await late(); } catch {} });`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
run(...['later.js', 'executor.js', 'resolvers.js', 'awaiter.js', 'hooks.js', 'suite.js', 'caught.js'].map((file) => [[file]]));`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
