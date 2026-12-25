// The programs measured: one per row, the same in the sandbox and in Node. `gen`: a generator of
// `packages/isolate-host/tests/fixtures/template` (the template tests' own), run as `node <gen> <out>`.
export const LIBS = ['pdf-lib', 'exceljs', 'docx', 'pptxgenjs'];
export const ROWS = [
  { name: 'empty', file: 'empty.cjs', source: '' },
  // A main module of mixed text (~450 KB): Cyrillic with short ASCII runs, the UTF-8 decode's slow side.
  {
    name: 'mixed text (main)',
    file: 'mixed.cjs',
    source: `module.exports = ${JSON.stringify('Привет, мир. Это строка: 42; '.repeat(9000))}.length;\n`,
  },
  ...LIBS.map((lib) => ({
    name: `require ${lib}`,
    lib,
    file: `req-${lib}.cjs`,
    source: `require('${lib}');\n`,
  })),
  { name: 'pdf (pdf-lib)', lib: 'pdf-lib', file: 'pdf.cjs', gen: 'pdf.cjs', args: ['out.pdf'] },
  { name: 'xlsx (exceljs)', lib: 'exceljs', file: 'xlsx.cjs', gen: 'xlsx.cjs', args: ['out.xlsx'] },
  { name: 'docx (docx)', lib: 'docx', file: 'docx.cjs', gen: 'docx.cjs', args: ['out.docx'] },
  {
    name: 'pptx (pptxgenjs)',
    lib: 'pptxgenjs',
    file: 'pptx.cjs',
    gen: 'pptx.cjs',
    args: ['out.pptx'],
  },
];
