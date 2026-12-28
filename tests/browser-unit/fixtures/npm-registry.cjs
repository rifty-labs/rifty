const registry = require('npm-registry-fetch');
const { Agent } = require('@npmcli/agent');
const https = require('node:https');
const [base, proxy, direct, untrusted] = process.argv.slice(2);
const rows = {};
const error = (e) =>
  e.body
    ? [e.code, e.body]
    : (e.feature === 'http.registry.redirect' ? undefined : e.feature) ||
      e.message.replaceAll(base, '<origin>');
const cell = async (name, run) => {
  try {
    rows[name] = await run();
  } catch (e) {
    rows[name] = error(e);
  }
};
const get = (path, options) =>
  registry(base + path, {
    fetchRetries: 0,
    npmCommand: 'install',
    authType: 'web',
    maxSockets: 15,
    ...options,
  });
const call = (path, agent, opts = {}) =>
  new Promise((resolve, reject) => {
    const req = https.get(base + path, { agent, ...opts }, (res) => {
      res.on('error', reject);
      res.on('end', () => resolve([res.statusCode, req.reusedSocket]));
      res.resume();
    });
    req.on('error', reject);
  });
async function main() {
  let etag;
  await cell('metadata', async () => {
    const r = await get('/ms', {
      npmSession: 'test-session',
      headers: { 'pacote-req-type': 'packument' },
    });
    etag = r.headers.get('etag');
    return [r.status, etag, await r.json()];
  });
  await cell('conditional', async () => {
    const r = await get('/ms', { npmSession: 'test-session', headers: { 'if-none-match': etag } });
    return [r.status, r.headers.get('etag'), await r.text()];
  });
  await cell('gzip', async () => (await get('/gzip')).json());
  await cell('tarball', async () =>
    (await (await get('/ms/-/ms-2.1.3.tgz')).buffer()).toString('base64'),
  );
  await cell('parallel', () =>
    Promise.all(
      Array.from({ length: 15 }, async (_, i) =>
        (await get(`/parallel/${i}`, { headers: { 'x-id': String(i) } })).text(),
      ),
    ),
  );
  const agent = new Agent({ maxSockets: 1, keepAlive: true });
  await cell('reuse', async () => [await call('/one', agent), await call('/two', agent)]);
  await cell('redirect', async () => (await get('/redirect')).text());
  for (const code of [404, 401]) await cell(code, async () => (await get(`/${code}`)).text());
  await cell('abort', async () => {
    const ac = new AbortController();
    const pending = get('/stall', { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    return (await pending).text();
  });
  await cell('timeout', async () => (await get('/stall', { timeout: 200 })).text());
  await cell('truncated', async () => (await get('/cut')).text());
  await cell('audit', async () =>
    (
      await get('/-/npm/v1/security/advisories/bulk', {
        method: 'POST',
        headers: { 'content-encoding': 'gzip' },
        body: require('node:fs').readFileSync(`${__dirname}/audit.gz`),
      })
    ).json(),
  );
  for (const name of ['authorization', 'proxy-authorization', 'cookie', 'npm-otp']) {
    await cell(name, () => call('/credentials', agent, { headers: { [name]: 'fixture' } }));
  }
  for (const protocol of ['http', 'https', 'socks5h']) {
    const owner = new Agent({ proxy: `${protocol}://${proxy}` });
    await cell(protocol, () => call('/proxy', owner));
    owner.destroy();
  }
  await cell('auth', () => call('/credentials', agent, { auth: 'fixture' }));
  await cell('mixed', () => call('/credentials', agent, { headers: { 'NpM-OtP': 'fixture' } }));
  await cell(
    'userinfo',
    () =>
      new Promise((resolve, reject) => {
        https
          .get(`${base.replace('//', '//fixture@')}/credentials`, { agent }, (r) => {
            r.resume();
            resolve(r.statusCode);
          })
          .on('error', reject);
      }),
  );
  await cell(
    'raw',
    () =>
      new Promise((resolve, reject) => {
        require('node:tls')
          .connect(Number(proxy.split(':')[1]), '127.0.0.1', resolve)
          .on('error', reject);
      }),
  );
  for (const [key, value] of Object.entries({
    rejectUnauthorized: false,
    ca: 'fixture',
    cert: 'fixture',
    key: 'fixture',
    servername: 'elsewhere.invalid',
  })) {
    const owner = new Agent({ [key]: value });
    await cell(key, () => call('/tls', owner));
    owner.destroy();
  }
  await cell(
    'facts',
    () =>
      new Promise((resolve, reject) => {
        const facts = [];
        https
          .get(`${base}/facts`, { agent }, (r) => {
            r.resume();
            resolve(facts);
          })
          .on('error', reject)
          .on('socket', (s) => {
            s.on('secureConnect', () => facts.push('secureConnect'));
            for (const member of ['authorized', 'getPeerCertificate', 'getCipher']) {
              try {
                facts.push(member === 'authorized' ? s.authorized : !!s[member]());
              } catch (e) {
                facts.push(error(e));
              }
            }
          });
      }),
  );
  // What a socket says of the certificate: who made it, and when it is read.
  await cell('authorized', async () => {
    const tls = require('node:tls');
    const FIELDS = ['authorized', 'authorizationError', 'secureConnecting'];
    // What a program does with any object: prints it, copies it, asks for its keys.
    const walk = (socket) => {
      try {
        const copies = [Object.assign({}, socket), { ...socket }].map((c) =>
          FIELDS.map((f) => c[f]),
        );
        const [keys, own] = [Object.keys(socket), FIELDS.map((f) => Object.hasOwn(socket, f))];
        return [
          require('node:util').inspect(socket).length > 0,
          copies,
          FIELDS.map((f) => f in socket),
          own,
          FIELDS.filter((f) => keys.includes(f)),
        ];
      } catch (e) {
        return error(e);
      }
    };
    const table = {};
    const secured = new Set();
    const look = (key, socket) => {
      // The event comes once to a socket.
      if (key.endsWith('secureConnect')) {
        if (secured.has(socket)) table[`${key}, twice`] = true;
        secured.add(socket);
      }
      if (!(key in table))
        table[key] = [
          ...FIELDS.map((name) => {
            try {
              return socket[name];
            } catch (e) {
              return error(e);
            }
          }),
          walk(socket),
        ];
    };
    const own = new https.Agent();
    own.createConnection = (o) => tls.connect(o);
    class Base extends https.Agent {
      createConnection(...args) {
        const socket = super.createConnection(...args);
        look(`${this.row}: createConnection`, socket);
        return socket;
      }
    }
    const kept = new https.Agent({ keepAlive: true, maxSockets: 1 });
    for (const [server, origin] of [
      ['trusted', base],
      ['untrusted', untrusted],
    ]) {
      const { hostname, port } = new URL(origin);
      await new Promise((resolve) => {
        const at = (moment) => look(`tls.connect, ${server}: ${moment}`, socket);
        const socket = tls.connect({ host: hostname, port: Number(port) || 443 });
        at('made');
        socket.on('connect', () => at('connect'));
        socket.on('secureConnect', () => at('secureConnect'));
        socket.on('data', () => at('answer'));
        socket.on('error', () => at('error'));
        socket.on('close', () => resolve(at('close')));
        socket.write(
          `GET /told HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nConnection: close\r\n\r\n`,
        );
      });
      const above = new Base();
      const npm = new Agent();
      for (const [name, agent] of [
        ['https.get', new https.Agent()],
        ['kept', kept],
        ['kept again', kept],
        ['own tls.connect', own],
        ['super.createConnection', above],
        ['npm', npm],
      ]) {
        const row = `${name}, ${server}`;
        above.row = row;
        await new Promise((resolve) => {
          let socket;
          const at = (moment) => socket && look(`${row}: ${moment}`, socket);
          const req = https.get(`${origin}/told`, { agent }, (res) => {
            at('answer');
            res.on('end', () => at('end')).resume();
          });
          req.on('socket', (s) => {
            socket = s;
            at('socket');
            req.on('finish', () => at('sent'));
            s.on('secureConnect', () => at('secureConnect'));
          });
          req.on('error', () => at('error'));
          req.on('close', () => setImmediate(() => resolve(at('close'))));
        });
      }
    }
    kept.destroy();
    return table;
  });
  for (const key of ['host', 'port', 'write']) {
    class Moved extends https.Agent {
      createConnection(o) {
        if (key === 'host') o.host = '127.0.0.1';
        if (key === 'port') o.port = Number(proxy.split(':')[1]);
        const socket = require('node:tls').connect(o);
        if (key === 'write') socket.write('invalid HTTP\r\n\r\n');
        return socket;
      }
    }
    const moved = new Moved();
    await cell(key, () => call('/moved', moved));
    moved.destroy();
  }
  await cell('direct', async () =>
    (await registry(`${direct}/direct`, { fetchRetries: 0 })).text(),
  );
  await cell('cors', async () => (await registry(`${direct}/cors`, { fetchRetries: 0 })).text());
  await cell('drain', async () => {
    class Failed extends Agent {
      connect(req, opts) {
        if (req.path === '/fail') throw Error('declined');
        return super.connect(req, opts);
      }
    }
    const a = new Failed({ maxSockets: 1 });
    const send = (path) =>
      call(path, a).then(
        ([code]) => code,
        (e) => e.feature || e.code || e.message,
      );
    try {
      return await Promise.all([send('/fail'), send('/two'), send('/three')]);
    } finally {
      a.destroy();
    }
  });
  await cell('object', async () => {
    const dest = new URL(base);
    const a = new Agent();
    try {
      return await new Promise((resolve, reject) => {
        https
          .get(
            { hostname: dest.hostname, port: dest.port || undefined, path: '/object', agent: a },
            (r) => {
              r.resume();
              resolve(r.statusCode);
            },
          )
          .on('error', reject);
      });
    } finally {
      a.destroy();
    }
  });
  await cell('queueAbort', async () => {
    const a = new Agent({ maxSockets: 1 });
    const ac = new AbortController();
    try {
      const send = (opts) =>
        call('/queue', a, opts).then(
          ([code]) => code,
          (e) => e.code || e.feature,
        );
      const batch = [send({ signal: ac.signal }), send(), send()];
      ac.abort();
      return await Promise.all(batch);
    } finally {
      a.destroy();
    }
  });
  await cell(
    'positional',
    () =>
      new Promise((resolve, reject) => {
        https
          .get(
            `${base}/positional`,
            {
              defaultPort: 443,
              createConnection(o) {
                return require('node:tls').connect(o.port, o.host, { minVersion: 'invalid' });
              },
            },
            (r) => {
              r.resume();
              resolve(r.statusCode);
            },
          )
          .on('error', (e) => resolve(e.code || e.feature || e.message));
      }),
  );
  for (const [name, connect] of [
    ['tlsPort', (o) => require('node:tls').connect(o.port, o.host)],
    ['tlsFresh', (o) => require('node:tls').connect({ host: o.host, port: o.port })],
    ['tcpPort', (o) => require('node:net').connect(o.port, o.host)],
    ['tcpFresh', (o) => require('node:net').connect({ host: o.host, port: o.port })],
  ]) {
    await cell(
      name,
      () =>
        new Promise((resolve, reject) => {
          const secure = name.startsWith('tls');
          const mod = secure ? https : require('node:http');
          mod
            .get(
              secure ? `${base}/factory` : `${direct}/direct`,
              {
                defaultPort: secure ? 443 : 80,
                createConnection: connect,
              },
              (r) => {
                r.resume();
                resolve(r.statusCode);
              },
            )
            .on('error', reject);
        }),
    );
  }
  await cell('idleLookup', async () => {
    const a = new Agent({
      timeout: 20,
      dns: {
        lookup(host, opts, cb) {
          setTimeout(() => cb(Object.assign(Error('failed'), { code: 'ELOOKUP' })), 100);
        },
      },
    });
    try {
      return await new Promise((resolve) => {
        https
          .get('https://pending.invalid/', { agent: a })
          .on('error', (e) => resolve(e.feature || e.code));
      });
    } finally {
      a.destroy();
    }
  });
  await cell('pendingLookup', async () => {
    const a = new Agent({ dns: { lookup() {} }, timeouts: { connection: 200 } });
    try {
      return await new Promise((resolve, reject) => {
        const q = https.get('https://pending.invalid/', { agent: a, timeout: 40 });
        q.on('timeout', () => q.destroy(Error('request timeout')));
        q.on('error', (e) => resolve(e.feature || e.code || e.message));
        q.on('response', (r) => {
          r.resume();
          reject(Error('unexpected response'));
        });
      });
    } finally {
      a.destroy();
    }
  });
  await cell('noContent', async () => {
    const response = await get('/no-content');
    return [response.status, await response.text()];
  });
  await cell(
    'slow',
    () =>
      new Promise((resolve, reject) => {
        https
          .get(`${base}/npm.tgz`, { agent }, (res) => {
            const hash = require('node:crypto').createHash('sha512');
            res.on('data', (chunk) => {
              hash.update(chunk);
              res.pause();
              setImmediate(() => res.resume());
            });
            res.on('end', () => resolve(hash.digest('base64')));
            res.on('error', reject);
          })
          .on('error', reject);
      }),
  );
  await cell('head', async () => (await call('/ms', agent, { method: 'HEAD' }))[0]);
  for (const [name, method, path] of [
    ['legacy', 'PUT', '/-/user/org.couchdb.user:fixture'],
    ['web', 'POST', '/-/v1/login'],
    ['publish', 'PUT', '/ms'],
  ]) {
    await cell(name, async () => {
      try {
        return (await call(path, agent, { method }))[0];
      } catch (e) {
        return [e.feature, e.message];
      }
    });
  }
  await cell('login', async () => {
    const Npm = require('./lib/npm.js');
    const args = process.argv.splice(2);
    const npm = new Npm({
      argv: [
        'login',
        '--auth-type=legacy',
        `--registry=${base}`,
        '--fetch-retries=0',
        '--logs-max=0',
        `--userconfig=${__dirname}/blank.npmrc`,
      ],
    });
    // Supply the two terminal answers at npm's proc-log input boundary.
    const input = (level, resolve) => {
      if (level === 'read') resolve('fixture');
    };
    try {
      const loaded = await npm.load();
      npm.unload();
      process.on('input', input);
      await npm.exec(loaded.command, loaded.args);
    } catch (e) {
      return e.message.replaceAll(base, '<origin>');
    } finally {
      process.off('input', input);
      process.argv.push(...args);
    }
  });
  const custom = new Agent({
    dns: {
      lookup: (_host, opts, cb) =>
        cb(null, ...(opts.all ? [[{ address: '127.0.0.1', family: 4 }]] : ['127.0.0.1', 4])),
    },
  });
  await cell('lookup', () => call('/lookup', custom));
  custom.destroy();
  agent.destroy();
  const script = `${__dirname}/nested.cjs`;
  await cell(
    'child',
    () =>
      new Promise((resolve, reject) => {
        require('node:child_process').execFile(process.execPath, [script, base], (e, out, err) =>
          e ? reject(Error(err)) : resolve(out.trim()),
        );
      }),
  );
  await cell(
    'worker',
    () =>
      new Promise((resolve, reject) => {
        const worker = new (require('node:worker_threads').Worker)(script, { workerData: base });
        worker.once('message', resolve).once('error', reject);
      }),
  );

  console.log(`@@REG${JSON.stringify(rows)}REG@@`);
}
main().catch((e) => console.error(e.stack));
