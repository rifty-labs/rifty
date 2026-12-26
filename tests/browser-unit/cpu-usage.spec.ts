// process.cpuUsage(): a page has no CPU clock, rifty sums a program's running time (ADR-0681).
// no-COI: tests/no-coi/cpu-usage.spec.ts.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { BUSY, expectCpuUsage } from './fixtures/cpu-usage.ts';

const program = fileURLToPath(new URL('./fixtures/cpu-usage.cjs', import.meta.url));

test('process.cpuUsage() grows with what the program computes, not with what it waits', async ({
  page,
}) => {
  const names = [...BUSY, 'server', 'idle', 'sleep', 'locked', 'syncFiles'];
  const node = execFileSync(process.execPath, [program, ...names], { encoding: 'utf8' });
  for (const [name, [user]] of Object.entries(JSON.parse(node) as Record<string, number[]>))
    if (['idle', 'sleep', 'locked'].includes(name)) expect(user, node).toBeLessThanOrEqual(100);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'cpu-usage',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/cpu-usage.cjs', readFileSync(program, 'utf8'));
    const { exit, out } = await execLine(page, `node cpu-usage.cjs ${names.join(' ')}`);
    expect(exit, out).toBe(0);
    expectCpuUsage(out, names);
    const [, system] = (JSON.parse(out) as Record<string, number[]>).syncFiles!;
    expect(system, out).toBeGreaterThan(0);
  } finally {
    await closeOwner(page);
  }
});

/** 200 ms of work, a second of waiting. */
const SPIN = 'for (const end = Date.now() + 200; Date.now() < end;);';
const PRINT =
  '{ const { user, system } = process.cpuUsage(); console.log(String((user + system) / 1000)); }';
const HEAD = "fetch('http://slow.test/')";
const BODY = `${HEAD}.then((reply) => reply.text())`;
const WORK_THEN_PRINT = `{ ${SPIN} setTimeout(() => ${PRINT}, 1000); }`;
const READINGS: Record<string, string> = {
  'at-the-end.cjs': `${SPIN} ${PRINT}`,
  'at-the-end.mjs': `${SPIN} ${PRINT}`,
  'in-a-timer.cjs': `${SPIN} setTimeout(() => ${PRINT}, 1000)`,
  'in-a-timer.mjs': `${SPIN} setTimeout(() => ${PRINT}, 1000)`,
  'behind-fetch.cjs': `${SPIN} ${BODY}.then(() => ${PRINT})`,
  // The first reading at the start: what runs behind the browser's promise is in the second.
  'after-headers.cjs': `process.cpuUsage(); ${HEAD}.then(() => ${WORK_THEN_PRINT})`,
  'after-body.cjs': `process.cpuUsage(); ${BODY}.then(() => ${WORK_THEN_PRINT})`,
  'after-cut-body.cjs': `process.cpuUsage(); fetch('http://slow.test/cut').then((reply) => reply.text()).catch(() => ${WORK_THEN_PRINT})`,
  'after-refusal.cjs': `process.cpuUsage(); fetch('http://slow.test/none').catch(() => ${WORK_THEN_PRINT})`,
  'behind-preload.cjs': PRINT,
  'asset.cjs': `${SPIN} require('node:zlib').gzipSync('text'); ${PRINT}`,
  'sqlite.cjs': `${SPIN} new (require('node:sqlite').DatabaseSync)(':memory:'); ${PRINT}`,
  'eval-worker.cjs': `new (require('node:worker_threads').Worker)(${JSON.stringify(`${SPIN} ${PRINT}`)}, { eval: true })`,
};

test('one reading of process.cpuUsage() has the main script, never the time it waited', async ({
  page,
}) => {
  // Its headers come after half a second, the body's end half a second later.
  const server = createServer((request, response) => {
    setTimeout(() => {
      if (request.url === '/none') return void response.destroy();
      response.writeHead(200, { 'access-control-allow-origin': '*' }).write('o');
      setTimeout(() => (request.url === '/cut' ? response.destroy() : response.end('k')), 500);
    }, 500);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  await page.context().route('http://slow.test/**', (route) => {
    const { pathname } = new URL(route.request().url());
    void route.continue({ url: `http://127.0.0.1:${port}${pathname}` });
  });
  // Files `node:zlib` and `node:sqlite` ask for in a blocking request.
  const assets = new Set<string>();
  await page.context().route(/(zlib|sql[^/]*)\.wasm/u, (route) => {
    assets.add(/(zlib|sql)[^/]*\.wasm/u.exec(route.request().url())![1]!);
    setTimeout(() => void route.continue(), 1000);
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'cpu-usage-once',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(READINGS))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await writeOwnerFile(page, '/scratch/spin.cjs', SPIN);
    await writeOwnerFile(
      page,
      '/scratch/wait.mjs',
      'await new Promise((done) => setTimeout(done, 1000));',
    );
    const seen: Record<string, string> = {};
    for (const line of [
      ...Object.keys(READINGS).map((name) =>
        name === 'behind-preload.cjs' ? `node -r ./spin.cjs ${name}` : `node ${name}`,
      ),
      'node --import ./spin.cjs behind-preload.cjs',
      'node --import ./wait.mjs --import ./spin.cjs behind-preload.cjs',
      'node --import ./wait.mjs at-the-end.cjs',
      `node --import ./wait.mjs -e "${SPIN} ${PRINT}"`,
      `node --import ./wait.mjs --input-type=module -e "${SPIN} ${PRINT}"`,
      `node -e "${SPIN} ${PRINT}"`,
    ])
      seen[line] = (await execLine(page, line)).out.trim();
    expect([...assets].sort()).toEqual(['sql', 'zlib']);
    // Node takes any number from 0 to 2 ** 53 - 1, and gives a negative difference.
    const { out } = await execLine(
      page,
      `node -p "const d = process.cpuUsage({ user: 0.5, system: Number.MAX_SAFE_INTEGER }); [Math.abs(d.user % 1), d.system < 0].join()"`,
    );
    expect(out.trim()).toBe('0.5,true');
    for (const [line, out] of Object.entries(seen)) {
      // physical: observed 200–205 ms, the wait is 1000 more (Chromium 148 linux-x64, 2026-12-25)
      expect(Number(out), `${line}: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(100);
      expect(Number(out), `${line}: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(600);
    }
  } finally {
    server.close();
    server.closeAllConnections();
    await closeOwner(page);
  }
});

async function installed(
  page: import('@playwright/test').Page,
  name: string,
  dependencies: Record<string, string>,
  main: string,
): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `cpu-usage-${name}`,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: name,
      templateId: `browser-unit:${name}`,
      files: {
        '/package.json': `{"name":"bu-${name}","private":true}\n`,
        '/main.cjs': main,
        ...registryLockFile('/package-lock.json', `bu-${name}`),
      },
      dependencies,
      firstMaterialization: { kind: 'install' },
      entryPath: '/main.cjs',
    },
  });
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
}

const WORK = 'const end = Date.now() + 300; while (Date.now() < end);';

test('prom-client counts the seconds a program computes', async ({ page }) => {
  await installed(
    page,
    'prom-client',
    { 'prom-client': '15.1.3' },
    `
const { register } = require('prom-client');
// collectDefaultMetrics() goes on to V8's heap spaces, which a page does not have.
require('prom-client/lib/metrics/processCpuTotal')(register);
${WORK}
setTimeout(async () => console.log(JSON.stringify((await register.getMetricsAsJSON()).map((m) => [m.name, m.values[0].value]))), 300);
`,
  );
  try {
    const { exit, out } = await execLine(page, 'node main.cjs');
    expect(exit, out).toBe(0);
    const seconds = Object.fromEntries(JSON.parse(out));
    expect(Object.keys(seconds)).toEqual([
      'process_cpu_user_seconds_total',
      'process_cpu_system_seconds_total',
      'process_cpu_seconds_total',
    ]);
    // physical: observed 0.302 s, margin 2× (Chromium 148 linux-x64, 2026-12-25)
    expect(seconds.process_cpu_seconds_total, out).toBeGreaterThanOrEqual(0.15);
  } finally {
    await closeOwner(page);
  }
});

test('OpenTelemetry starts with its auto-instrumentations and reports process.cpu.time', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await installed(
    page,
    'otel',
    { '@opentelemetry/api': '1.10.0', '@opentelemetry/auto-instrumentations-node': '0.85.0' },
    `
const { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { HostMetricsInstrumentation } = require('@opentelemetry/instrumentation-host-metrics');
const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({ exporter });
// Its network group waits for systeminformation, which answers on no platform it does not know.
new HostMetricsInstrumentation({ metricGroups: ['process.cpu'] }).setMeterProvider(new MeterProvider({ readers: [reader] }));
${WORK}
setTimeout(async () => {
  await reader.forceFlush();
  const [time] = exporter.getMetrics()[0].scopeMetrics[0].metrics;
  console.log(JSON.stringify([time.descriptor.name, ...time.dataPoints.map((p) => [p.attributes['cpu.mode'], p.value])]));
  process.exit();
}, 300);
`,
  );
  try {
    const { exit, out } = await execLine(page, 'node main.cjs');
    expect(exit, out).toBe(0);
    const [name, user, system] = JSON.parse(out);
    expect([name, user[0], system[0]]).toEqual(['process.cpu.time', 'user', 'system']);
    // physical: observed 0.381 s, margin 2.5× (Chromium 148 linux-x64, 2026-12-25)
    expect(user[1], out).toBeGreaterThanOrEqual(0.15);

    const env =
      'OTEL_LOG_LEVEL=info OTEL_NODE_RESOURCE_DETECTORS=none OTEL_TRACES_EXPORTER=none OTEL_METRICS_EXPORTER=none OTEL_LOGS_EXPORTER=none';
    for (const flag of ['-r', '--import']) {
      const started = await execLine(
        page,
        `${env} node ${flag} @opentelemetry/auto-instrumentations-node/register -p "'the program ran'"`,
      );
      expect(started.exit, started.out).toBe(0);
      expect(started.out).toContain('OpenTelemetry automatic instrumentation started successfully');
      expect(started.out).toContain('the program ran');
    }
  } finally {
    await closeOwner(page);
  }
});
