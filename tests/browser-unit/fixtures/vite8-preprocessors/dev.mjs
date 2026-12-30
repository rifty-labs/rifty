// What the dev server answers for each stylesheet.
import { createServer } from 'vite';
const server = await createServer({
  server: { middlewareMode: true, ws: false },
  logLevel: 'warn',
});
for (const file of ['/theme.less', '/notes.styl'])
  console.log(file, (await server.transformRequest(`${file}?direct`)).code);
await server.close();
