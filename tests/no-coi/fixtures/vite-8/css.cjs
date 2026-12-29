const { bundleAsync, transform } = require('lightningcss');
const { writeFileSync } = require('node:fs');

const code = '.a { color: #ff0000; & .b { inset: 0; } }';
writeFileSync('a.css', '@import "./b.css"; .a { color: rgb(0 0 255) }');
writeFileSync('b.css', code);
const minified = transform({ filename: 'a.css', code: Buffer.from(code), minify: true }).code;
bundleAsync({ filename: 'a.css', minify: true }).then(({ code }) =>
  console.log(
    require('./node_modules/lightningcss/package.json').version,
    `${minified}`,
    `${code}`,
  ),
);
