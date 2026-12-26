// cjs-module-lexer's JS lexer (`lexer.js`) → runtime-js `module-loader/cjs-lexer/generated/`, edited
// at exact anchors to answer as Node 24.16.0's own lexer does: merve (MIT, Node's `deps/merve`), a C++
// port of the same code with rules of its own, read there and carried over below.
// `cjs-static-exports.test.ts` holds the result to the running Node's.
//   --write | --check
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transform } from 'esbuild';
import { cliMode, emit, esbuildVersion } from './node-sources.mjs';

const mode = cliMode(process.argv, 'generate-cjs-lexer.mjs', 'the lexer');
const VERSION = '2.2.0';
const SHA256 = '38c6e2ee98eea2d2ffa5d6bc9f51d40c3b4f2b1125f826c6302b1ad773f408ca';
const MERVE_COPYRIGHT = 'Copyright 2026 Yagiz Nizipli';

const require = createRequire(new URL('../../packages/runtime-js/package.json', import.meta.url));
const entry = require.resolve('cjs-module-lexer');
let text = await readFile(entry, 'utf8');
const sha256 = createHash('sha256').update(text).digest('hex');
if (sha256 !== SHA256) throw new Error(`cjs-module-lexer drift: ${sha256}; compare it to Node's`);

const lexerLicense = (await readFile(new URL('LICENSE', pathToFileURL(entry)), 'utf8')).trimEnd();
const permission = lexerLicense.slice(lexerLicense.indexOf('Permission is hereby granted'));
const license = `${lexerLicense}

---

Rules carried over from merve (https://github.com/nodejs/merve), MIT License

${MERVE_COPYRIGHT}

${permission}
`;

function once(anchor) {
  if (text.split(anchor).length !== 2) throw new Error(`cjs-lexer anchor drift: ${anchor}`);
  return text.indexOf(anchor);
}
function edit(from, to) {
  once(from);
  text = text.replace(from, () => to);
}
/** Everything from `from` up to `to`. */
function cut(from, to, by) {
  text = text.slice(0, once(from)) + by + text.slice(once(to));
}

// A keyword is a whole word, also at the start of the text: not the end of `getExif(…) / 2`.
edit(
  '(pos === 0 || isBrOrWsOrPunctuatorNotDot(source.charCodeAt(pos - match.length)))',
  'keywordStart(pos - match.length + 1)',
);
cut(
  "return source.charCodeAt(curPos) === 101/*e*/ && source.startsWith('whil', curPos - 4) ||",
  '\n}\n\nfunction isPunctuator (ch) {',
  "return readPrecedingKeyword(curPos, 'while') || readPrecedingKeyword(curPos, 'for') || readPrecedingKeyword(curPos, 'if');",
);
edit("source.startsWith('catc', curPos - 4)", "readPrecedingKeyword(curPos, 'catch')");
edit("source.startsWith('finall', curPos - 6)", "readPrecedingKeyword(curPos, 'finally')");
edit("source.startsWith('els', curPos - 3)", "readPrecedingKeyword(curPos, 'else')");
edit("!source.startsWith('va', bPos - 2)", "!readPrecedingKeyword(bPos, 'var')");
edit(
  "!source.startsWith('le', bPos - 2) && !source.startsWith('cons', bPos - 4)",
  "!readPrecedingKeyword(bPos, 'let') && !readPrecedingKeyword(bPos, 'const')",
);

// `/` after a block that starts the text is a regular expression; after a hashbang, a division.
edit(
  '(isExpressionTerminator(openTokenPosStack[openTokenDepth]) ||',
  '(openTokenPosStack[openTokenDepth] === -1 || isExpressionTerminator(openTokenPosStack[openTokenDepth]) ||',
);
edit(
  `        break;
    }
  }

  while (pos++ < end) {
    ch = source.charCodeAt(pos);

    if (ch === 32`,
  `        break;
    }
    lastTokenPos = pos;
  }

  while (pos++ < end) {
    ch = source.charCodeAt(pos);

    if (ch === 32`,
);

// Every character past ASCII belongs to an identifier; none is white space. No identifier tables.
edit('return c > 8 && c < 14 || c === 32 || c === 160;', 'return c > 8 && c < 14 || c === 32;');
edit('return c > 8 && c < 14 || c === 32 || c === 160 ||', 'return c > 8 && c < 14 || c === 32 ||');
cut(
  "// This function and it's callees are duplicated in src/lexer.js",
  'function identifier () {',
  `function isIdentifierStart (ch) {
  return ch > 96 && ch < 123 || ch > 64 && ch < 91 || ch === 95 || ch === 36 || ch > 127;
}

function isIdentifierChar (ch) {
  return isIdentifierStart(ch) || ch > 47 && ch < 58;
}

`,
);

// Babel's `export *`: the first binding of a name counts, of the first 255.
edit('  starExportMap,\n', '  starExportMap,\n  starExports,\n');
edit(
  '  starExportMap = Object.create(null);\n',
  '  starExportMap = Object.create(null);\n  starExports = 0;\n',
);
edit(
  'lastStarExportSpecifier = decode(source.slice(reexportStart, reexportEnd));',
  'lastStarExportSpecifier = source.slice(reexportStart, reexportEnd);',
);
edit(
  'starExportMap[starExportId] = lastStarExportSpecifier;',
  'if (starExports++ < 255) starExportMap[starExportId] ??= lastStarExportSpecifier;',
);
edit(
  "ch !== 116/*t*/ && !source.startsWith('rue', pos + 1)",
  "ch !== 116/*t*/ || !source.startsWith('rue', pos + 1)",
);

// A getter it cannot follow takes no name away from another assignment.
edit(
  `      if (expt) {
        unsafeGetters.add(decode(expt));
      }
`,
  '',
);
edit(' && !unsafeGetters.has(expt)', '');
edit('  unsafeGetters = new Set();\n', '');
edit('  unsafeGetters,\n', '');

// `module.exports = { a: require('b') }` names `a`, reexports `b` and ends there; so does a getter,
// without a name.
edit(
  `        // nothing more complex than identifier expressions for now
        if (!identifier()) {
          pos = revertPos;
          return;
        }
        ch = source.charCodeAt(pos);
      }
      _exports`,
  `        if (!(ch === 114/*r*/ && tryParseRequire(ExportAssign)) && !identifier()) {
          pos = revertPos;
          return;
        }
        ch = source.charCodeAt(pos);
      }
      else if (source.slice(startPos, endPos) === 'get' && identifier()) {
        ch = commentWhitespace();
        if (ch === 40/*(*/) {
          pos = revertPos;
          return;
        }
      }
      _exports`,
);
edit(
  `        // nothing more complex than identifier expressions for now
        if (!identifier()) {`,
  '        if (!(ch === 114/*r*/ && tryParseRequire(ExportAssign)) && !identifier()) {',
);

// Escapes: `\x80`–`\xff` are bytes of UTF-8, a surrogate counts in a pair of one form, a line
// continuation is its line break, no octal ones.
cut(
  'function decode (str) {',
  'function parseSource (cjsSource) {',
  String.raw`const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const SIMPLE = { __proto__: null, n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

function decode (str) {
  if (str[0] !== '"' && str[0] !== "'") return str;
  let high = -1, braced, lone = false;
  const decoded = str.slice(1, -1).replace(/(?:\\x[89a-fA-F].)+|\\(u\{[^}]*\}|u.{4}|x..|[^])/g, (match, escape, at) => {
    if (escape === undefined)
      return utf8.decode(Uint8Array.from(match.slice(2).split('\\x'), (hex) => parseInt(hex, 16)));
    if (escape.length === 1) return SIMPLE[escape] ?? escape;
    const code = parseInt(escape.replace(/[^\da-fA-F]/g, ''), 16);
    if (code >> 11 === 27) {
      if (code < 0xDC00) {
        lone ||= high !== -1;
        high = at + match.length;
        braced = escape[1] === '{';
      }
      else {
        lone ||= high !== at || braced !== (escape[1] === '{');
        high = -1;
      }
    }
    return String.fromCodePoint(code);
  });
  return lone || high !== -1 ? undefined : decoded;
}

`,
);
cut(
  'const initPromise = Promise.resolve();',
  'module.exports.parse = parseCJS;',
  'export { parseCJS as parse };\n',
);
edit('module.exports.parse = parseCJS;', '');

const { code } = await transform(text, {
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
});
const out = `// Generated by tools/publishing/generate-cjs-lexer.mjs; do not edit.
// cjs-module-lexer ${VERSION} lexer.js, sha256 ${sha256}, with rules of merve 1.2.2; esbuild ${esbuildVersion}. MIT.
${code}`;
await emit(
  mode,
  fileURLToPath(
    new URL('../../packages/runtime-js/src/module-loader/cjs-lexer/generated/', import.meta.url),
  ),
  { 'cjs-lexer.js': out, LICENSE: license },
  'cjs-lexer',
  'pnpm cjs-lexer:generate',
);
console.log(`cjs-lexer ${mode}: ${VERSION}, ${Buffer.byteLength(out)} bytes`);
