import type { ParityCase } from '../../src/types.ts';

/** `asyncId()` is one number a resource, growing, never the main script's 1; a domain changes nothing. */
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { AsyncResource } = require('node:async_hooks');
    const { EventEmitterAsyncResource } = require('node:events');
    const ids = [];
    const make = () => {
      const one = new AsyncResource('ONE');
      const emitter = new EventEmitterAsyncResource({ name: 'TWO' });
      ids.push(one.asyncId(), emitter.asyncId);
      console.log(one.asyncId() === one.asyncId(), emitter.asyncId === emitter.asyncResource.asyncId());
    };
    make();
    new AsyncResource('THREE').runInAsyncScope(make);
    const domain = require('node:domain').create();
    domain.run(make);
    setTimeout(() => {
      make();
      console.log(ids.length, new Set(ids).size, ids.every((id, at) => Number.isSafeInteger(id) && id > (ids[at - 1] ?? 1)));
    }, 1);
  `,
};

export default c;
