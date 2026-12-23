require('node:module').registerHooks({
  load: (u, c, x) => {
    const r = u.endsWith('.ts')
      ? {
          format: 'commonjs',
          source: `console.log('hooked', require.main === module, ${JSON.stringify(c.format ?? null)}, ${JSON.stringify(c.conditions)})`,
          shortCircuit: true,
        }
      : x(u, c);
    return r;
  },
});
