// A program's own `.ts` handler, as pirates makes it: strips the types and calls the default one.
const Module = require('node:module');
const js = Module._extensions['.js'];
Module._extensions['.ts'] = (module, filename) => {
  const compile = module._compile;
  module._compile = (source, name) => {
    module._compile = compile;
    compile.call(module, source.replace(': number', ''), name);
  };
  js(module, filename);
};
Module.registerHooks({ resolve: (specifier, context, next) => next(specifier, context) });
