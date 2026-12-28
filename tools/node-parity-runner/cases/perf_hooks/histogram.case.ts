import type { ParityCase } from '../../src/types.ts';

// Node's own `histogram.js` over rifty's port of the native `hdr_histogram`: readings of the same
// samples are Node's bit for bit, at every bucket configuration.
const c: ParityCase = {
  code: `
    const perf = require('node:perf_hooks');
    const { createHistogram, monitorEventLoopDelay } = perf;
    for (const name of ['createHistogram', 'monitorEventLoopDelay']) {
      const d = Object.getOwnPropertyDescriptor(perf, name);
      console.log(name, perf[name].name, perf[name].length, d.enumerable, d.writable, d.configurable);
    }
    const attempt = (label, run) => {
      try {
        console.log(label, run());
      } catch (error) {
        console.log(label, error.name, error.code, error.message);
      }
    };
    const readings = (h) =>
      JSON.stringify([
        h.count, h.min, h.max, h.mean, h.stddev, h.exceeds,
        [1e-9, 1, 50, 75, 97.5, 99, 99.9, 99.999, 100].map((p) => h.percentile(p)),
        [...h.percentiles],
      ]);
    const big = (h) =>
      [h.countBigInt, h.minBigInt, h.maxBigInt, h.exceedsBigInt, h.percentileBigInt(50), [...h.percentilesBigInt]]
        .flat(2)
        .join();

    const empty = createHistogram();
    console.log(readings(empty), big(empty), empty.constructor.name);

    // xorshift: the same samples on both sides, over the whole safe-integer range.
    let state = 0x9e3779b97f4a7c15n;
    const next = () => {
      state ^= (state << 13n) & 0xffffffffffffffffn;
      state ^= state >> 7n;
      state ^= (state << 17n) & 0xffffffffffffffffn;
      return state;
    };
    const sample = () => Number(next() >> (11n + (next() % 52n))) || 1;
    const configs = [
      undefined,
      { figures: 1 }, { figures: 2 }, { figures: 4 }, { figures: 5, highest: 3_600_000 },
      { lowest: 1000 }, { lowest: 7, highest: 14 }, { lowest: 1, highest: 2 },
      { lowest: 4096, highest: 2 ** 40, figures: 2 },
      { lowest: 1n, highest: 2n ** 63n - 1n, figures: 1 },
    ];
    for (const options of configs) {
      const h = createHistogram(options);
      for (let i = 0; i < 300; i++) h.record(sample());
      console.log(readings(h), big(h));
      h.reset();
      h.record(5);
      console.log(readings(h));
    }
    // Every power of two as the unit: \`log(lowest) / log(2)\`, truncated, picks the bucket width.
    const units = [];
    for (let e = 0; e < 52; e++) {
      const h = createHistogram({ lowest: 2 ** e, highest: Number.MAX_SAFE_INTEGER, figures: 1 });
      h.record(Number.MAX_SAFE_INTEGER - 1);
      h.record(2 ** e * 3);
      units.push(h.max, h.min, h.percentile(50));
    }
    console.log(units.join());

    const wide = createHistogram({ lowest: 1n, highest: 2n ** 63n - 1n });
    wide.record(2n ** 62n + 12345n);
    wide.record(1n);
    console.log(readings(wide), big(wide));
    attempt('bigint 0', () => wide.record(0n));
    attempt('bigint 2^63', () => wide.record(2n ** 63n));

    const limit = 2n ** 63n - 1n;
    wide.reset();
    wide.record(limit);
    console.log(readings(wide), big(wide));
    wide.record(limit); // signed sum wraps
    console.log(readings(wide), big(wide));
    wide.record(1);
    console.log(readings(wide), big(wide));

    const coarse = createHistogram({ lowest: 1000 });
    coarse.record(1);
    const merged = createHistogram();
    merged.add(coarse); // the source bucket's lower bound is zero
    console.log(readings(merged), big(merged));
    merged.record(2_000_000);
    console.log(readings(merged), big(merged));
    merged.reset();
    console.log(readings(merged), big(merged));
    merged.record(2_000_000);
    merged.record(2_100_000);
    console.log(readings(merged), big(merged));

    // Guest iteration hooks cannot observe the native histogram's storage.
    for (const key of ['forEach', 'findIndex']) {
      attempt(key, () => {
        Float64Array.prototype[key] = () => { throw new Error(key); };
        try { return readings(merged); }
        finally { delete Float64Array.prototype[key]; }
      });
    }

    const a = createHistogram();
    const b = createHistogram({ figures: 2 });
    const small = createHistogram({ highest: 100 });
    for (let i = 1; i <= 50; i++) { a.record(i * 7); b.record(i * 1000); small.record(i * 3); }
    console.log(small.count, small.exceeds);
    a.add(b);
    small.add(a);
    console.log(readings(a), readings(small));
    console.log(JSON.stringify(a));
    // Layout aside: rifty's inspect keeps one line.
    const text = (value) => require('node:util').inspect(value).replace(/\\s+/g, ' ');
    console.log(text(b), text({ b }), text(empty), text(monitorEventLoopDelay()));

    const delta = createHistogram();
    delta.recordDelta();
    console.log('one delta', delta.count);
    delta.recordDelta();
    console.log('two deltas', delta.count, delta.min > 0, delta.max < 1e9);

    attempt('record 0', () => a.record(0));
    attempt('record 1.5', () => a.record(1.5));
    attempt('record string', () => a.record('1'));
    attempt('percentile 0', () => a.percentile(0));
    attempt('percentile 101', () => a.percentile(101));
    attempt('percentile string', () => a.percentile('1'));
    attempt('add', () => a.add({}));
    attempt('lowest', () => createHistogram({ lowest: 0 }));
    attempt('highest', () => createHistogram({ lowest: 10, highest: 19 }));
    attempt('highest bigint', () => createHistogram({ lowest: 10n, highest: 19n }));
    attempt('figures', () => createHistogram({ figures: 6 }));
    attempt('options', () => createHistogram(null));
    attempt('illegal constructor', () => new a.constructor());
    attempt('receiver', () => Object.getPrototypeOf(a).record.call({}, 1));
  `,
};

export default c;
