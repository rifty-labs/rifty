// Study for ADR-0739: today's node-crypto.wasm, and the same with OpenSSL's TLS 1.2/1.3 and probe.cc.
//   node docs/backlog/net/reference/tls/build.mjs OUT_DIR    (TMPDIR with 1 GB; the pinned toolchain in ~/.cache)
// Writes OUT_DIR/{base,tls}.wasm and prints their sizes. No QUIC, SRP, SRTP.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
let text = readFileSync(here('../../../../../tools/publishing/generate-node-crypto.mjs'), 'utf8');
const edit = (from, to) => {
  if (!text.includes(from)) throw new Error(`the generator has no ${from}`);
  text = text.replace(from, to);
};
edit(
  "(!path.startsWith('openssl/ssl/') || /\\/(?:tls_pad|ssl3_cbc)\\.c$/.test(path)) &&",
  "(process.env.TLS || !path.startsWith('openssl/ssl/') || /\\/(?:tls_pad|ssl3_cbc)\\.c$/.test(path)) &&",
);
edit(
  "!path.includes('crypto/thread/');",
  "!path.includes('crypto/thread/') && !(process.env.TLS && /ssl\\/(quic\\/(?!quic_tls\\.c)|rio)|tls_srp|t1_trce|bss_dgram_pair/.test(path));",
);
edit(
  "'STATIC_LEGACY',",
  "'STATIC_LEGACY', ...(process.env.TLS ? ['QUIC', 'QLOG', 'SRTP', 'SRP', 'SSL_TRACE'].map((name) => `OPENSSL_NO_${name}`) : []),",
);
edit(
  'await forwards(work, host);',
  `await forwards(work, host);
    if (process.env.TLS) {
      const file = join(host, 'node-host.cc');
      const source = await readFile(file, 'utf8');
      const [from, to] = ['// No TLS in this module', '/** One call of a bound function'].map((mark) => source.indexOf(mark));
      await writeFile(file, source.slice(0, from) + (await readFile(process.env.PROBE, 'utf8')) + source.slice(to));
    }`,
);
edit(
  'const args = process.argv.slice(2);',
  `{
  const pins = JSON.parse(await readFile(join(GEN, 'sources.json'), 'utf8'));
  const { code } = await compile(pins, join(homedir(), '.cache/rifty-zlib-wasm'));
  await writeFile(process.env.OUT, code);
  const { gzipSync } = await import('node:zlib');
  console.log(process.env.OUT, code.length, 'gzip', gzipSync(code, { level: 9 }).length);
  process.exit(0);
}
const args = process.argv.slice(2);`,
);
const generator = here('../../../../../tools/publishing/zz-tls-study.mjs');
writeFileSync(generator, text);
try {
  for (const [name, TLS] of [
    ['base', ''],
    ['tls', '1'],
  ])
    execFileSync(process.execPath, [generator], {
      env: { ...process.env, TLS, OUT: `${out}/${name}.wasm`, PROBE: here('probe.cc') },
      stdio: 'inherit',
    });
} finally {
  rmSync(generator);
}
