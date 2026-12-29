/** A project that npm starts through `node --run`: its server, by a script of its own. */
export const NODE_RUN_PORT = 3127;
export const NODE_RUN_SERVER: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: 'served',
    version: '1.0.0',
    scripts: { start: 'node --run start-server', 'start-server': 'node server/server.js' },
  }),
  'server/server.js': `const { NODE_RUN_SCRIPT_NAME, npm_lifecycle_event } = process.env;
require('node:http')
  .createServer((req, res) => {
    res.end([req.url, NODE_RUN_SCRIPT_NAME, npm_lifecycle_event].join(' '));
    if (req.url === '/last') console.log('last request');
  })
  .listen(${NODE_RUN_PORT}, () => console.log('listening'));
`,
};
export const NODE_RUN_ANSWER = '/a start-server start';
/** Prints `ECONNREFUSED` once nobody listens. */
export const NODE_RUN_PROBE = `node -e "require('http').get('http://localhost:${NODE_RUN_PORT}/').on('error', (e) => console.log(e.code))"`;
