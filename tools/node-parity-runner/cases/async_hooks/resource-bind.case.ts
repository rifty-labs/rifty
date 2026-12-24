import type { ParityCase } from '../../src/types.ts';

/** `AsyncResource.bind` and `resource.bind` (raw-body, on-finished, fastify and undici wrap callbacks in them). */
export default {
  code: `
const { AsyncResource } = require('node:async_hooks');
const show = (name, run) => { try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message); } };
function sum(a, b) { return [this === globalThis ? 'global' : this && this.tag, a, b]; }
const strict = (function () { 'use strict'; return function (...a) { return [this && this.tag, ...a]; }; })();
const { asyncResource, ...rest } = Object.getOwnPropertyDescriptors(AsyncResource.bind(strict));
console.log(rest.length, asyncResource.enumerable, asyncResource.configurable);
const receiver = { tag: 'receiver' };
console.log(AsyncResource.bind(sum).length, AsyncResource.bind(sum).call(receiver, 1, 2), AsyncResource.bind(strict)(3));
console.log(AsyncResource.bind(strict, 'TYPE', { tag: 'fixed' }).call(receiver, 4), AsyncResource.bind(strict, 'TYPE', null)(5));
const resource = new AsyncResource('R');
console.log(resource.bind(strict).call(receiver, 6), resource.bind(strict, { tag: 'given' })(7), resource.bind(sum).length);
console.log(AsyncResource.bind.name, AsyncResource.bind.length, AsyncResource.prototype.bind.length);
show('throws', () => AsyncResource.bind(() => { throw new Error('inner'); })());
show('static 1', () => AsyncResource.bind(1));
show('static nothing', () => AsyncResource.bind());
show('instance {}', () => resource.bind({}));
`,
} satisfies ParityCase;
