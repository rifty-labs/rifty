// Without `[hash]`: lightningcss-wasm hashes the absolute name of the file (`lightningcss.md`).
export default {
  css: { transformer: 'lightningcss', lightningcss: { cssModules: { pattern: '[name]-[local]' } } },
  build: { cssMinify: 'lightningcss' },
};
