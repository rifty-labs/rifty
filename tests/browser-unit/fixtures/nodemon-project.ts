import { readFileSync } from 'node:fs';
import { registryLockFile } from '../../registry-locks/locks.ts';

export const source = (id: number) => `import express from 'express'
const app = express()
app.get('/', (_req, res) => { res.json({ id: ${id} as number }) })
app.listen(3111, () => console.log('ts up'))`;
export const projectFiles = () => ({
  'package.json': readFileSync(
    new URL('../../registry-locks/bu-nodemon-ts-node/package.json', import.meta.url),
    'utf8',
  ),
  ...registryLockFile('package-lock.json', 'bu-nodemon-ts-node'),
  'tsconfig.json':
    '{"compilerOptions":{"module":"commonjs","target":"es2022","esModuleInterop":true,"skipLibCheck":true}}',
  'src/index.ts': source(1),
});
