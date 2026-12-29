import type { ParityCase } from '../../src/types.ts';

/** `url.Url` before and after its methods come from their file (ADR-0640), a program's own among them. */
export default {
  code: `
    const url = require('node:url');
    const { Url } = url;
    const made = new Url();
    console.log(Url.name, Url.length, made, Object.keys(Url.prototype), made.constructor === Url);
    const shape = (f) => [typeof f, f.name, f.length, Object.keys(f)];
    const { parse } = Url.prototype;
    Url.prototype.format = function mine() { return 'mine ' + this.pathname; };
    delete Url.prototype.parseHost;
    made.parse('/a/../b?c#d', true);
    console.log(made, made.format(), 'parseHost' in made);
    console.log(Object.keys(Url.prototype), shape(url.parse), shape(url.format), shape(url.resolve), shape(url.resolveObject));
    const other = new Url();
    parse.call(other, '/p?q');
    console.log(other, url.parse('/p') instanceof Url, url.parse === require('url').parse);
    const taken = url.parse('/a');
    console.log(Url.prototype.parse === parse, taken.parse === parse);
    for (const run of [
      () => url.format({ protocol: 'http', host: 'h', auth: 'a\\ud800' }),
      () => url.parse('http://a\\ud800@h/').href,
      () => url.resolve('http://a\\ud800@h/', 'b'),
    ]) try { console.log(run()); } catch (e) { console.log(e.name, e.code, e.message); }
    console.log(url.parse(taken) === taken, url.resolve('/one/two', 'three'));
    for (const wrong of [undefined, 5, {}]) try { url.parse(wrong); } catch (e) { console.log(e.name, e.code, e.message); }
  `,
} satisfies ParityCase;
