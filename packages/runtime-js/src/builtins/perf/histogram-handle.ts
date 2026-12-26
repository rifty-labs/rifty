/**
 * `internalBinding('performance')`'s histogram handles, read by Node's `internal/histogram.js` and
 * `internal/perf/event_loop_delay.js` (generated): `src/histogram.cc` over the parts it calls of
 * `deps/histogram` (HdrHistogram_c, CC0-1.0 / BSD-2-Clause), Node v24.16.0. Values are int64 there,
 * BigInt here.
 */
import { withCode } from '../../internal/primordial-error.ts';

const now = performance.now.bind(performance);
const hrtime = (): bigint => BigInt(Math.floor(now() * 1e6));
const INT64_MAX = 2n ** 63n - 1n;

/** log2 as the C code takes it. */
const log2 = (value: number): number => Math.log(value) / Math.log(2);

/** Bits a positive int64 needs. */
function bitLength(value: bigint): number {
  const high = Number(value >> 32n);
  return high === 0 ? 32 - Math.clz32(Number(value)) : 64 - Math.clz32(high);
}

function bucketsToCover(highest: bigint, subBuckets: number, unit: number): number {
  let untrackable = BigInt(subBuckets) << BigInt(unit);
  let buckets = 1;
  while (untrackable <= highest) {
    if (untrackable > INT64_MAX / 2n) return buckets + 1;
    untrackable <<= 1n;
    buckets++;
  }
  return buckets;
}

class Histogram {
  /** log2 of the narrowest bucket's width. */
  readonly #unit: number;
  readonly #halfMagnitude: number;
  readonly #half: number;
  readonly #mask: bigint;
  readonly #highest: bigint;
  readonly #counts: Float64Array;
  #total = 0;
  #min = INT64_MAX;
  #max = 0n;
  #count = 0;
  #exceeds = 0;
  #previous = 0n;

  constructor(lowest: number | bigint, highest: number | bigint, figures: number) {
    const low = BigInt.asIntN(64, BigInt(lowest));
    this.#highest = BigInt.asIntN(64, BigInt(highest));
    this.#halfMagnitude = Math.ceil(log2(2 * 10 ** figures)) - 1;
    this.#half = 2 ** this.#halfMagnitude;
    this.#unit = Math.trunc(log2(Number(low)));
    // Reached by BigInt limits only (`histogram.js` checks numbers): a failed native CHECK there.
    if (low < 1n || low * 2n > this.#highest || this.#unit + this.#halfMagnitude > 61)
      throw new RangeError('Histogram limits Node.js aborts the process on');
    this.#mask = BigInt(this.#half * 2 - 1) << BigInt(this.#unit);
    this.#counts = new Float64Array(
      (bucketsToCover(this.#highest, this.#half * 2, this.#unit) + 1) * this.#half,
    );
  }

  /** The bucket of `value`: width 2^(unit + bucket), and the value's place in it. */
  #bucket(value: bigint): number {
    return bitLength(value | this.#mask) - this.#unit - (this.#halfMagnitude + 1);
  }
  #index(value: bigint): number {
    const bucket = this.#bucket(value);
    return bucket * this.#half + Number(value >> BigInt(bucket + this.#unit));
  }
  #valueAt(index: number): bigint {
    const bucket = Math.max(Math.floor(index / this.#half) - 1, 0);
    return BigInt(index - bucket * this.#half) << BigInt(bucket + this.#unit);
  }
  #lowestEquivalent(value: bigint): bigint {
    const shift = BigInt(this.#bucket(value) + this.#unit);
    return (value >> shift) << shift;
  }
  #width(value: bigint): bigint {
    return 1n << BigInt(this.#bucket(value) + this.#unit);
  }
  #highestEquivalent(value: bigint): bigint {
    return this.#lowestEquivalent(value) + this.#width(value) - 1n;
  }
  #medianEquivalent(value: bigint): bigint {
    return this.#lowestEquivalent(value) + (this.#width(value) >> 1n);
  }

  #add(value: bigint, count: number): boolean {
    if (value < 0n || value > this.#highest) return false;
    const index = this.#index(value);
    if (index >= this.#counts.length) return false;
    this.#counts[index] = (this.#counts[index] as number) + count;
    this.#total += count;
    if (value < this.#min && value !== 0n) this.#min = value;
    if (value > this.#max) this.#max = value;
    return true;
  }
  #recordOne(value: bigint): void {
    if (this.#add(value, 1)) this.#count++;
    else this.#exceeds++;
  }

  record(value: number | bigint): void {
    const int64 = BigInt(value);
    if (int64 < 1n || int64 > INT64_MAX)
      throw withCode(new RangeError('value is out of range'), 'ERR_OUT_OF_RANGE');
    this.#recordOne(int64);
  }
  /** Records the time since the last call; the first only starts the clock. */
  recordDelta(): void {
    const time = hrtime();
    if (this.#previous > 0n) this.#recordOne(time - this.#previous);
    this.#previous = time;
  }
  add(other: Histogram): void {
    this.#count += other.#count;
    this.#exceeds += other.#exceeds;
    if (other.#previous > this.#previous) this.#previous = other.#previous;
    other.#counts.forEach((count, index) => {
      if (count !== 0) this.#add(other.#valueAt(index), count);
    });
  }
  reset(): void {
    this.#counts.fill(0);
    this.#total = 0;
    this.#min = INT64_MAX;
    this.#max = 0n;
    this.#count = 0;
    this.#exceeds = 0;
    this.#previous = 0n;
  }

  count(): number {
    return this.#count;
  }
  countBigInt(): bigint {
    return BigInt(this.#count);
  }
  exceeds(): number {
    return this.#exceeds;
  }
  exceedsBigInt(): bigint {
    return BigInt(this.#exceeds);
  }
  min(): number {
    return Number(this.minBigInt());
  }
  minBigInt(): bigint {
    if ((this.#counts[0] as number) > 0) return 0n;
    return this.#min === INT64_MAX ? INT64_MAX : this.#lowestEquivalent(this.#min);
  }
  max(): number {
    return Number(this.maxBigInt());
  }
  maxBigInt(): bigint {
    return this.#max === 0n ? 0n : this.#highestEquivalent(this.#max);
  }
  #firstIndex(): number {
    // add() can copy a literal zero, which #min ignores. INT64_MAX is also a valid sample.
    return this.#total === 0 || this.#counts[0] ? 0 : this.#index(this.#min);
  }
  mean(): number {
    let sum = 0n;
    const last = this.#index(this.#max);
    for (let index = this.#firstIndex(); index <= last; index++) {
      const count = this.#counts[index] as number;
      if (count !== 0) sum += BigInt(count) * this.#medianEquivalent(this.#valueAt(index));
    }
    return Number(BigInt.asIntN(64, sum)) / this.#total;
  }
  stddev(): number {
    const mean = this.mean();
    let squares = 0;
    const last = this.#index(this.#max);
    for (let index = this.#firstIndex(); index <= last; index++) {
      const count = this.#counts[index] as number;
      if (count === 0) continue;
      const deviation = Number(this.#medianEquivalent(this.#valueAt(index))) - mean;
      squares += deviation * deviation * count;
    }
    return Math.sqrt(squares / this.#total);
  }
  percentile(percentile: number): number {
    return Number(this.percentileBigInt(percentile));
  }
  percentileBigInt(percentile: number): bigint {
    const wanted = Math.max(Math.trunc((percentile / 100) * this.#total + 0.5), 1);
    let seen = 0;
    const last = this.#index(this.#max);
    for (let index = this.#firstIndex(); index <= last; index++) {
      seen += this.#counts[index] as number;
      if (seen >= wanted) return this.#highestEquivalent(this.#valueAt(index));
    }
    return this.#highestEquivalent(0n);
  }
  percentiles(into: Map<number, number>): void {
    this.#eachPercentile((percentile, value) => into.set(percentile, Number(value)));
  }
  percentilesBigInt(into: Map<number, bigint>): void {
    this.#eachPercentile((percentile, value) => into.set(percentile, value));
  }
  /** `hdr_iter_percentile` with one tick per half distance to 100. */
  #eachPercentile(report: (percentile: number, value: bigint) => void): void {
    let index = this.#firstIndex() - 1;
    let seen = 0;
    let next = 0;
    while (seen < this.#total) {
      const count = this.#counts[++index] as number;
      seen += count;
      while (count !== 0 && next <= (100 * seen) / this.#total) {
        report(next, this.#valueAt(index));
        if (seen >= this.#total) break;
        next += 100 / 2 ** (Math.trunc(log2(100 / (100 - next))) + 1);
      }
    }
    report(100, index === -1 ? 0n : this.#valueAt(index));
  }
}

interface Repeating {
  unref(): unknown;
  close(): unknown;
}
/** `setInterval` of the realm the monitor belongs to. */
export type Repeat = (callback: () => void, delay: number) => Repeating;

/** `IntervalHistogram`: the time between fires of an unref'd repeating timer. */
class EventLoopDelay extends Histogram {
  readonly #repeat: Repeat;
  readonly #resolution: number;
  #timer: Repeating | undefined;

  constructor(repeat: Repeat, resolution: number) {
    super(1000, INT64_MAX, 3);
    this.#repeat = repeat;
    this.#resolution = resolution;
  }
  start(): void {
    this.#timer = this.#repeat(() => this.recordDelta(), this.#resolution);
    this.#timer.unref();
  }
  stop(): void {
    this.#timer?.close();
  }
}

export const performanceBinding = (repeat: Repeat) => ({
  Histogram,
  createELDHistogram: (resolution: number) => new EventLoopDelay(repeat, resolution),
});
