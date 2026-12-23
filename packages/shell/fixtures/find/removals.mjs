// What the table of removals runs: every condition × action below over one small tree of old and
// fresh entries (`capture-removals.mjs`, `tests/find-removals.test.ts`).
const DAY = 86_400_000;
const OLD = 20.5 * DAY;
const REF = 5.5 * DAY;
const NEW = 60_000;
/** path → [size in bytes, or `null`: a directory, or a link's target; age in ms]. */
export const entries = {
  ref: [0, REF],
  t: [null, NEW],
  'old.d': [null, OLD],
  'old.d/f': [1, OLD],
  't/old': [1, OLD],
  't/new': [9000, NEW],
  't/old0': [0, OLD],
  't/new0': [0, NEW],
  't/é': [1, OLD],
  't/a b': [1, NEW],
  't/old.e': [null, OLD],
  't/new.e': [null, NEW],
  't/lold': ['old.oo', OLD],
  't/lnew': ['new.oo', NEW],
  't/lout': ['../old.d', NEW],
  't/lnone': ['none', OLD],
  // <the directory>.<what is in it>
  't/old.oo': [null, OLD],
  't/old.oo/old': [9000, OLD],
  't/old.oo/old0': [0, OLD],
  't/old.nn': [null, OLD],
  't/old.nn/new': [1, NEW],
  't/old.nn/new.e': [null, NEW],
  't/new.oo': [null, NEW],
  't/new.oo/old': [1, OLD],
  't/new.oo/old.e': [null, OLD],
  't/new.on': [null, NEW],
  't/new.on/new0': [0, NEW],
  't/new.on/keep': [null, OLD],
  't/new.on/keep/old': [1, OLD],
  't/keep': [null, OLD],
  't/keep/old': [9000, OLD],
  't/keep/new.e': [null, NEW],
};

// Not `t/lout/` itself: `rm -rf link/` is rm's matter (`backlog/shell/rm-recursive-link-slash`).
const STARTS = ['t', 't -mindepth 1 -maxdepth 1', 't/lout/ -mindepth 1', 't/lnew old.d'];
const TYPES = ['', '-type f', '-type d', '-type l'];
const TESTS = [
  '',
  '-mtime +7',
  '-mtime -7',
  '-mtime 20',
  '-mmin -30',
  '-newer ref',
  '-empty',
  '-size 0',
  '-size -8',
  '-size +8',
  '-name old*',
  '-name *[![:alnum:].]*',
  '-path */old.*/*',
  '-mtime +7 -empty',
  '( -empty -o -mtime +7 )',
];
/** What comes before the tests; the last one empties a directory, or changes its time, first. */
const BEFORE = [
  '',
  '-name keep -prune -o',
  '-path */new.o* -prune -o',
  '-exec rm -rf {}/old {}/new.e ;',
];
/** [before the tests, after them]. */
const ACTIONS = [
  ['', '-delete'],
  ['-depth', '-delete'],
  ['-depth', '-exec rm -rf {} ;'],
  ['', '-exec rm -rf {} ;'],
  ['', '-exec rm {} +'],
  ['', '-exec rm -rf {} +'],
];
/** Every argument list, as words with one space between. */
export const lists = STARTS.flatMap((start) =>
  BEFORE.flatMap((before) =>
    TYPES.flatMap((type) =>
      TESTS.flatMap((test) =>
        (test === '' ? [''] : ['', '!']).flatMap((not) =>
          ACTIONS
            // `-prune` with `-delete` needs a `-depth`; with nothing before, that is `-delete` alone.
            .filter(([depth, action]) => action !== '-delete' || (depth === '') === (before === ''))
            .map(([depth, action]) =>
              [start, depth, before, type, not, test, action].filter(Boolean).join(' '),
            ),
        ),
      ),
    ),
  ),
);
