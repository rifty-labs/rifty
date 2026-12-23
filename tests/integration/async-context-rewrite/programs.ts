/** Random programs whose output tells what their declarations, closures and jobs did. */
export function* programs(seed: number, count: number): Generator<string> {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  type Part = string | (() => string);
  const one = (...parts: readonly Part[]): string => {
    const part = parts[below(parts.length)] as Part;
    return typeof part === 'string' ? part : part();
  };
  let literals = 0;
  let generator = false;
  const literal = () => String(++literals);
  const name = () => one('g', 'g', 'h', 'x', 'arguments');
  const declared = () =>
    one(
      () => `var ${name()} = ${literal()}`,
      () => `function ${name()}() { return ${literal()} }`,
      () => `let ${name()} = 1`,
      () => `typeof ${name()}`,
    );
  const log = () => `L(${expression(0)});`;
  const inner = (depth: number) => (depth > 0 ? body(depth - 1) : log());
  function expression(depth: number): string {
    return one(
      literal,
      literal,
      'this === undefined',
      'S(() => arguments.length)',
      () => `typeof ${name()}`,
      () => `S(() => ${name()})`,
      () => `S(() => ${name()}())`,
      () => `S(() => ${name()} = ${literal()})`,
      () => `S(() => eval(${JSON.stringify(declared())}))`,
      () => `await ${literal()}`,
      () => `await (async () => { ${depth > 0 ? body(depth - 1) : ''} })()`,
    );
  }
  function statement(depth: number): string {
    if (generator && below(5) === 0)
      return one(
        () => `L(yield ${literal()});`,
        'yield* [1, 2];',
        () => `yield* (async function* () { ${depth > 0 ? body(depth - 1) : ''} })();`,
        () => `try { yield ${literal()}; } catch (e) { L(e); }`,
        () => `try { yield* [1, 2]; } finally { ${log()} }`,
      );
    const block = () => inner(depth);
    const fn = () => `function ${name()}() { return ${literal()} }`;
    return one(
      fn,
      fn,
      () => `async ${fn()}`,
      () => `if (1) ${fn()}`,
      () => `var ${name()} = ${expression(depth)};`,
      () => `var ${name()};`,
      () => `let ${name()} = ${expression(depth)};`,
      () => `const c${literal()} = ${expression(depth)};`,
      () => `class ${name()} { static v = ${literal()} }`,
      log,
      log,
      () => `${name()} = ${literal()};`,
      () => `{ ${block()} }`,
      () => `if (${below(3)}) { ${block()} } else { ${block()} }`,
      () => `switch (${below(2)}) { case 0: ${block()} default: ${block()} }`,
      () => `try { ${block()} } catch (${one('e', name)}) { ${block()} }`,
      () => `try { ${block()} } finally { ${block()} }`,
      () => `for (${one('var', 'let')} ${name()} of [1, 2]) { ${block()} }`,
      () => `for await (${one('var', 'let', 'const')} ${name()} of [1, 2]) { ${block()} }`,
      () => `for (let i = 0; i < 2; i++) { if (i) ${one('continue', 'break')}; ${block()} }`,
      () => `l${literal()}: { ${block()} }`,
      () => `{ using u = D('${literal()}'); ${block()} }`,
      () => `{ await using u = D('${literal()}'); ${block()} }`,
      () => `{ await using u = D('${literal()}'), v = S2(${below(3)}); ${block()} }`,
      () => `for (await using u of [D('${literal()}')]) { ${block()} }`,
      () => `if (${below(4)} === 0) return ${expression(depth)};`,
      () => `if (${below(6)} === 0) throw ${literal()};`,
      () => `await ${literal()};`,
      () => `await ${literal()};`,
    );
  }
  function body(depth: number): string {
    return Array.from({ length: 1 + below(4) }, () => statement(depth)).join(' ');
  }
  for (let made = 0; made < count; ) {
    generator = below(3) === 0;
    const parameters = one(
      '',
      '',
      name,
      () => `${name()} = 1`,
      () => `{ ${name()} }`,
      () => `...${name()}`,
    );
    const star = generator ? '*' : '';
    const call = `(async function${star}${one('', ' own')}(${parameters}) { ${body(2)} }).call(1, {}, 2)`;
    const step = `i === ${below(9)} ? it.throw(9) : i === ${below(9)} ? it.return(P(8)) : it.next(i)`;
    const run = generator
      ? `(async () => { const it = ${call}; for (let i = 0; i < 9; i++) { const r = await (${step}); L(JSON.stringify(r)); if (r.done) break; } })()`
      : call;
    const source = `${PRELUDE}\nover(${run});`;
    try {
      new Function(source);
    } catch {
      continue; // two names that clash: no program
    }
    made++;
    yield source;
  }
}

const PRELUDE = `const log = [];
const text = (v) => { try { return typeof v === 'function' ? 'fn ' + v.name + String(v) : typeof v === 'object' && v ? 'object' : typeof v + ' ' + String(v); } catch { return 'no text'; } };
const L = (v) => { log.push(text(v)); };
const P = (v) => Promise.resolve(v);
const S = (f) => { try { return f(); } catch (e) { return e && e.name + ' ' + e.message; } };
const S2 = (n) => { if (n === 1) throw new Error('no resource'); return n ? D('second') : null; };
const D = (n) => ({ [Symbol.dispose]() { L('d' + n); }, async [Symbol.asyncDispose]() { L('D' + n); await 1; L('E' + n); } });
const over = (p) => p.then((v) => print(log.join() + ' = ' + text(v)), (e) => print(log.join() + ' ! ' + (e && e.name ? e.name + ' ' + e.message : e)));`;
