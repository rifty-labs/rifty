import type { ParityCase } from '../../src/types.ts';

const child = `
  const http = require('http');
  const from = require('node:module').createRequire(process.argv[1]);
  const modules = [http, from('node:http'), from('./dep.cjs')];
  Promise.all(modules.map(mod => new Promise(resolve => {
    const req = mod.get(process.env.TARGET, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => finish(res.statusCode + ':' + body));
    });
    req.on('error', err => finish(err.feature || err.code));
    function finish(route) {
      resolve([mod === http, req.agent === http.globalAgent, req.agent.marker || '-', route].join('/'));
    }
  }))).then(rows => {
    http.globalAgent.marker = 'prior-child';
    process.stdout.write(rows.join(' '));
  });
`;
const dep = "module.exports = require('http');";
const rows = (route: string) => Array(3).fill(`true/true/-/${route}`).join(' ');
const direct = `0 0 ${rows('200:target')}`;
const proxied = `1 0 ${rows('200:proxy')}`;
const refused = `1 0 ${rows('http.Agent.proxyEnv')}`;

export default {
  kind: 'http',
  patchesSharedRealm: true,
  cwd: '/work',
  // The runner mounts module sources at /work and the filesystem at /.
  setup: { files: { 'work/child.cjs': child, 'work/dep.cjs': dep, 'dep.cjs': dep } },
  code: `
    const process = require('node:process');
    const http = require('node:http');
    const { spawn } = require('node:child_process');
    http.globalAgent.marker = 'parent';
    const hits = { target: 0, proxy: 0 };
    const serve = name => http.createServer((req, res) => {
      hits[name]++;
      res.end(name);
    });
    const target = serve('target'), proxy = serve('proxy');
    const url = server => 'http://127.0.0.1:' + server.address().port + '/';
    function run(flag) {
      const env = { NODE_USE_ENV_PROXY: flag, TARGET: url(target), HTTP_PROXY: url(proxy) };
      const child = spawn(process.execPath, [process.cwd() + '/child.cjs'], { cwd: process.cwd(), env });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => process.stdout.write(chunk));
      child.on('close', code => {
        console.log(flag, code, output);
        if (flag === '1') return run('0');
        console.log('hits', hits.target, hits.proxy, http.globalAgent.marker);
        target.close();
        proxy.close();
      });
    }
    target.listen(0, '127.0.0.1', () => proxy.listen(0, '127.0.0.1', () => run('1')));
  `,
  // ADR-0600. Node must hit the proxy three times. A direct fallback or a stale
  // refusal fails even if both runtimes were to start producing the same output.
  nodeDeclared(node) {
    if (node.trim() !== [proxied, direct, 'hits 3 3 parent'].join('\n'))
      throw new Error(`Unexpected Node child routes: ${node}`);
    return [refused, direct, 'hits 3 0 parent'].join('\n');
  },
} satisfies ParityCase;
