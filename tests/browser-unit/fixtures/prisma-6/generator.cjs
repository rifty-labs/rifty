// A generator of the project, which `prisma generate` starts as a program: it asks for an engine, and is given
// the path; no setting of rifty is its.
const { writeFileSync } = require('node:fs');
const manifest = { defaultOutput: './own', prettyName: 'own', requiresEngines: ['schemaEngine'] };
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === 'generate') {
      const settings = Object.keys(process.env).filter((name) => /PRISMA_.*ENGINE_/.test(name));
      const [path] = Object.values(params.binaryPaths.schemaEngine);
      writeFileSync('own.txt', JSON.stringify([settings, path]));
    }
    const result = method === 'getManifest' ? { manifest } : null;
    console.error(JSON.stringify({ jsonrpc: '2.0', result, id }));
  });
