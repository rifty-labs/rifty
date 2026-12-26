/**
 * Lines to keep in a `git diff`, and in a merge where no line is rare: Myers' shortest edit in
 * linear space, with git's rules for the lines it leaves out and for where it gives up. Lists of
 * numbers, equal lines as equal numbers.
 */

/** A search dearer than this may be given up. */
const DEAR = 256;
/** Equal lines in a row that make a path good. */
const STRAIGHT = 20;
/** How far around a crowded line to look for missing ones. */
const AROUND = 100;
const CROWD = 1024;
/** Beyond any index: a diagonal no path has reached. */
const FAR = 2 ** 30;

interface Box {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  /** Cut where the paths meet, whatever it costs. */
  readonly exact: boolean;
}
/** A point one front has reached: `dx` and `dy` lines from its corner, on diagonal `k` = dx - dy. */
interface Point {
  readonly front: Front;
  readonly k: number;
  readonly dx: number;
  readonly dy: number;
}
interface Candidate extends Point {
  readonly gain: number;
  /** The gain without the drift. */
  readonly worth: number;
}

/** A power of two near the square root. */
const root = (n: number): number => 2 ** n.toString(4).length;

/** Clears the marks of the lines to keep. `tally`: a zero for each kind of line, zeros again after. */
export function keepMost(
  x: Int32Array,
  y: Int32Array,
  changedX: Uint8Array,
  changedY: Uint8Array,
  tally: Int32Array,
): void {
  let start = 0;
  let [endX, endY] = [x.length, y.length];
  while (start < endX && start < endY && x[start] === y[start]) start++;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }
  changedX.fill(0, 0, start).fill(0, endX);
  changedY.fill(0, 0, start).fill(0, endY);

  const placesX = worthSearching(x, y, start, endX, tally);
  const placesY = worthSearching(y, x, start, endY, tally);
  search(
    placesX.map((at) => x[at] as number),
    placesY.map((at) => y[at] as number),
    (i, j) => {
      changedX[placesX[i] as number] = 0;
      changedY[placesY[j] as number] = 0;
    },
  );
}

/** Places in `own` from `start` to `end`, without the lines `other` lacks and crowded ones among them. */
function worthSearching(
  own: Int32Array,
  other: Int32Array,
  start: number,
  end: number,
  tally: Int32Array,
): Int32Array {
  for (const line of other) (tally[line] as number)++;
  const crowd = Math.min(CROWD, root(own.length));
  const missing = (at: number): boolean => tally[own[at] as number] === 0;
  const crowded = (at: number): boolean => (tally[own[at] as number] as number) >= crowd;

  const lost = (at: number): boolean => {
    let all = 2;
    let crowds = 2;
    for (const step of [-1, 1]) {
      const crowdsBefore = crowds;
      let length = 0;
      for (let k = at + step; length < AROUND && k >= start && k < end; k += step) {
        if (crowded(k)) crowds++;
        else if (!missing(k)) break;
        length++;
      }
      if (length === crowds - crowdsBefore) return false;
      all += length;
    }
    return crowds * 4 < all;
  };

  const places: number[] = [];
  for (let at = start; at < end; at++) {
    if (!missing(at) && !(crowded(at) && lost(at))) places.push(at);
  }
  for (const line of other) tally[line] = 0;
  return Int32Array.from(places);
}

function search(x: Int32Array, y: Int32Array, keep: (i: number, j: number) => void): void {
  const limit = Math.max(DEAR, root(x.length + y.length + 3));
  const down = new Front(x, y, 1);
  const up = new Front(x.slice().reverse(), y.slice().reverse(), -1);
  const boxes: Box[] = [{ x0: 0, x1: x.length, y0: 0, y1: y.length, exact: false }];
  for (let box = boxes.pop(); box; box = boxes.pop()) {
    let { x0, x1, y0, y1 } = box;
    while (x0 < x1 && y0 < y1 && x[x0] === y[y0]) keep(x0++, y0++);
    while (x0 < x1 && y0 < y1 && x[x1 - 1] === y[y1 - 1]) keep(--x1, --y1);
    if (x0 === x1 || y0 === y1) continue;
    down.enter(x0, y0, x1 - x0, y1 - y0);
    up.enter(x.length - x1, y.length - y1, x1 - x0, y1 - y0);
    const met = meet(down, up, box.exact ? Number.POSITIVE_INFINITY : limit);
    const { front, dx, dy } = met.point;
    const [i, j] = front === down ? [x0 + dx, y0 + dy] : [x1 - dx, y1 - dy];
    boxes.push({ x0, x1: i, y0, y1: j, exact: met.exact || front === down });
    boxes.push({ x0: i, x1, y0: j, y1, exact: met.exact || front === up });
  }
}

/**
 * The furthest points that a number of edits reaches from one corner of a box, a diagonal each.
 * Everything is counted from that corner; the upward front has the lists reversed for it.
 */
class Front {
  /** The diagonals of the last round: every second one from `low` to `high`. */
  low = 0;
  high = 0;
  private edits = 0;
  private fromX = 0;
  private fromY = 0;
  private width = 0;
  private height = 0;
  private readonly zero: number;
  /** `dx` of the point on each diagonal, from `zero` on. */
  private readonly reached: Int32Array;

  constructor(
    private readonly x: Int32Array,
    private readonly y: Int32Array,
    /** 1 where a higher `k` is a higher i - j, else -1. */
    readonly sense: 1 | -1,
  ) {
    this.zero = y.length + 1;
    this.reached = new Int32Array(x.length + y.length + 3);
  }

  enter(fromX: number, fromY: number, width: number, height: number): void {
    Object.assign(this, { fromX, fromY, width, height, low: 0, high: 0, edits: 0 });
    this.reached[this.zero] = 0;
  }

  /** One edit more. The point that met the other front, or whether a path went straight for long. */
  advance(other: Front): Point | boolean {
    const { x, y, fromX, fromY, width, height, zero, reached, sense } = this;
    const edits = ++this.edits;
    const low = edits > height ? ((edits - height) & 1) - height : -edits;
    const high = edits > width ? width - ((edits - width) & 1) : edits;
    if (low === -edits) reached[zero + low - 1] = -FAR;
    if (high === edits) reached[zero + high + 1] = -FAR;
    [this.low, this.high] = [low, high];

    // The other front counts this diagonal as `facing - k`, if it was on it in its last round.
    const facing = width - height;
    const crossed = ((facing - edits - other.edits) & 1) === 0;
    const [first, last] = crossed ? [facing - other.high, facing - other.low] : [FAR, FAR];
    const theirs = other.reached;
    const mirror = zero + facing;
    let long = false;
    let met: number | undefined;
    let before = reached[zero + low - 1] as number;
    for (let k = low; k <= high; k += 2) {
      const after = reached[zero + k + 1] as number;
      const start = before < after ? after : before + 1;
      before = after;
      const shift = fromY - k;
      let dx = start;
      while (dx < width && dx - k < height && x[fromX + dx] === y[shift + dx]) dx++;
      reached[zero + k] = dx;
      if (dx - start > STRAIGHT) long = true;
      // Of several the highest i - j counts.
      if (k >= first && k <= last && dx + (theirs[mirror - k] as number) >= width) {
        if (met === undefined || sense > 0) met = k;
      }
    }
    if (met === undefined) return long;
    const dx = reached[zero + met] as number;
    return { front: this, k: met, dx, dy: dx - met };
  }

  /** The points of the last round worth more than `least`, those outside the box moved to its edge. */
  candidates(least: number): Candidate[] {
    const found: Candidate[] = [];
    for (let k = this.low; k <= this.high; k += 2) {
      const dx = Math.min(this.reached[this.zero + k] as number, this.width, this.height + k);
      const gain = 2 * dx - k;
      const worth = gain - Math.abs(k);
      if (worth > least) found.push({ front: this, k, dx, dy: dx - k, gain, worth });
    }
    return found;
  }

  /** Whether equal lines lead straight to a point that has some of both lists ahead. */
  isStraight({ dx, dy }: Point): boolean {
    if (dx < STRAIGHT || dy < STRAIGHT || dx === this.width || dy === this.height) return false;
    const [endX, endY] = [this.fromX + dx, this.fromY + dy];
    for (let n = 1; n <= STRAIGHT; n++) if (this.x[endX - n] !== this.y[endY - n]) return false;
    return true;
  }
}

/** Where to cut a box whose first lines differ, and its last ones; `exact` where the fronts met. */
function meet(down: Front, up: Front, limit: number): { point: Point; exact: boolean } {
  const higher = (a: Point, b: Point): number => b.front.sense * b.k - a.front.sense * a.k;
  const better = (a: Candidate, b: Candidate): number =>
    b.front.sense - a.front.sense || b.worth - a.worth || higher(a, b);
  const further = (a: Candidate, b: Candidate): number =>
    b.gain - a.gain || a.front.sense - b.front.sense || higher(a, b);
  const all = (least: number): Candidate[] =>
    [down, up].flatMap((front) => front.candidates(least));

  for (let edits = 1; ; edits++) {
    const ahead = down.advance(up);
    if (typeof ahead === 'object') return { point: ahead, exact: true };
    const back = up.advance(down);
    if (typeof back === 'object') return { point: back, exact: true };
    if (limit === Number.POSITIVE_INFINITY) continue;

    const good =
      edits > DEAR && (ahead || back)
        ? all(4 * edits).filter((point) => point.front.isStraight(point))
        : [];
    const [point] = good.length > 0 || edits < limit ? good.sort(better) : all(-FAR).sort(further);
    if (point) return { point, exact: false };
  }
}
