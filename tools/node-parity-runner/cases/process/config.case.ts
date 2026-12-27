import type { ParityCase } from '../../src/types.ts';

/** `process.config` as Node's object; what a package reads from it, not the options Node was built with. */
const c: ParityCase = {
  kind: 'stdin', // rifty's own process: the plain run has the host's
  stdin: [],
  code: `
    const { value, ...attributes } = Object.getOwnPropertyDescriptor(process, 'config');
    console.log(attributes, value === process.config, Object.keys(value).sort());
    for (const part of [value, value.variables, value.target_defaults])
      console.log(typeof part, Object.isFrozen(part), Object.getPrototypeOf(part) === Object.prototype);
    process.config = {};
    console.log(process.config === value);
    // node-gyp-build, @napi-rs/cli's loaders (oxc-parser, rolldown), newrelic, dd-trace.
    const { variables } = process.config;
    console.log(variables.arm_version, variables.shlib_suffix === 'dll.a', typeof variables.node_bogus);
  `,
};

export default c;
