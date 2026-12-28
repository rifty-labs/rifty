/** `util.inherits`: `super_` is hidden, as Node defines it; the refusals of what is not a constructor. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { inherits } = require('node:util');
    function Base() {}
    Base.prototype.hello = function () { return 'hello ' + this.name; };
    function Child(name) { this.name = name; }
    Child.own = 1;
    inherits(Child, Base);
    const { value, ...flags } = Object.getOwnPropertyDescriptor(Child, 'super_');
    console.log(value === Base, JSON.stringify(flags), Object.keys(Child), new Child('a').hello());
    const object = { prototype: {} };
    inherits(object, Base);
    console.log(object.prototype.hello === Base.prototype.hello, Object.keys(object));
    let reads = 0;
    inherits(function () {}, Object.defineProperty(() => {}, 'prototype', { get() { reads += 1; return Base.prototype; } }));
    console.log('reads', reads);
    for (const pair of [[null, Base], [undefined, Base], [Child, null], [Child, undefined], [Child, () => {}], [Child, {}]])
      try { inherits(...pair); } catch (e) { console.log(e.name, e.code, e.message); }
  `,
};

export default c;
