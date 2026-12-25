// The process's main by a URL with a query.
require('node:module').registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    return context.parentURL ? found : { ...found, url: `${found.url}?i=1` };
  },
});
