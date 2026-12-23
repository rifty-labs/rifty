const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const root = pathToFileURL(`${__dirname}/`).href;
const s = (v) => String(v).replaceAll(root, '~/').replaceAll(__dirname, '~');
const kind = (source) =>
  source == null ? String(source) : typeof source === 'string' ? 'string' : source.constructor.name;
exports.s = s;
exports.trace = (tag) =>
  registerHooks({
    resolve(specifier, context, next) {
      console.log(
        `${tag}R`,
        s(specifier),
        '<',
        s(context.parentURL),
        JSON.stringify(context.importAttributes),
        context.conditions.join(),
      );
      const r = next(specifier, context);
      console.log(`${tag}r`, s(r.url), r.format, Object.keys(r).join());
      return r;
    },
    load(url, context, next) {
      console.log(
        `${tag}L`,
        s(url),
        context.format,
        JSON.stringify(context.importAttributes),
        context.conditions.join(),
      );
      const r = next(url, context);
      console.log(
        `${tag}l`,
        r.format,
        kind(r.source),
        r.shouldBeReloadedByCJSLoader,
        s(r.responseURL),
      );
      return r;
    },
  });
