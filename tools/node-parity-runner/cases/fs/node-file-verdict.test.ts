// `nodeFileVerdict` (the Workbench/SDK `node-file-parity` rows' assertion): a row whose Node races
// (`nodeInvariant`) asserts the race's invariant of live Node and rifty — with Node's output equal to
// rifty's pin it passes, with a line breaking it it fails — while a pinned row without one fails on
// Node's output equal to the pin («pinned row equals Node»).
import { describe, expect, it } from 'vitest';
import {
  type NodeFileOutcome,
  builtinPrograms,
  coiBuiltinPrograms,
  entryPrograms,
  fatalPrograms,
  nodeFilePins,
  nodeFileVerdict,
} from '../../../../tests/browser-unit/fixtures/node-file-programs.ts';
import {
  stackHookFatalPrograms,
  stackHookPrograms,
  stackHookRealmPrograms,
} from '../../../../tests/browser-unit/fixtures/stack-hook-programs.ts';
import { noCoiNeverEnding } from '../../../../tests/browser-unit/fixtures/unsettled-tla-programs.ts';

const program = (name: string) => {
  const found = [...builtinPrograms, ...coiBuiltinPrograms].find((p) => p.name === name);
  if (found === undefined) throw new Error(`no program ${name}`);
  return found;
};
const pinned = (name: string) => nodeFilePins['no-COI'][name] as NodeFileOutcome;

describe("nodeFileVerdict with Node giving rifty's pinned line", () => {
  it('a row whose Node races passes', () => {
    const name = 'fs-signal-too-late-sibling-rejection';
    expect(program(name).nodeInvariant).toBeDefined();
    const verdict = () =>
      nodeFileVerdict(expect, 'no-COI', {
        program: program(name),
        expected: pinned(name),
        actual: pinned(name),
      });
    expect(verdict).not.toThrow();
  });
  // Each line a measured Node run never gave, as the live oracle's output.
  it.each([
    ['fs-signal-too-late-sibling-rejection', 'A ABORT_ERR ABORT_ERR ""\n', 'the read is ENOENT'],
    ['fs-signal-too-late-sibling-rejection', 'A ENOENT ok ""\n', 'the write is ok'],
    ['fs-signal-too-late-sibling-rejection', 'A ENOENT ABORT_ERR "new"\n', 'the write is ok'],
    ['fs-signal-too-late-sibling-callback', 'B w=ok r1=ABORT_ERR r2=ok "new"\n', 'r1 is ok'],
    ['fs-signal-too-late-sibling-callback', 'B w=ok r1=ok r2=ok ""\n', 'the write is ok'],
    ['fs-signal-too-late-sibling-callback', 'B w=ABORT_ERR r1=ok r2=ok "new"\n', 'the write is ok'],
    [
      'fs-signal-too-late-sibling-callback',
      'B w=ok r1=ok r2=ENOENT "new"\n',
      'r2 is ok or ABORT_ERR',
    ],
  ])('%s: Node giving %j fails (%s)', (name, stdout, clause) => {
    const verdict = () =>
      nodeFileVerdict(expect, 'no-COI', {
        program: program(name),
        expected: { ...pinned(name), stdout },
        actual: pinned(name),
      });
    // The received value: the clause the line breaks.
    expect(verdict).toThrow(`expected '${clause}`);
  });
  // COI worker rows: Node's other answer passes; a line Node never gave — the thread's 'error'
  // lost, or arriving after its exit — fails.
  const terminate = 'worker-error-terminate-race';
  // Pinned "invariant": Node's most frequent line stands in for both sides.
  const terminateNode = {
    stdout: 'message before\nexit 1\nterminate resolved 1\n',
    stderr: '',
    exitCode: 0,
  };
  const coi = (name: string) =>
    name === terminate ? terminateNode : (nodeFilePins.COI[name] as NodeFileOutcome);
  const listeners = 'worker-error-thread-listeners';
  const [message, error, ...rest] = coi(listeners).stdout.split(/(?<=\n)/u);
  it.each([
    [terminate, 'message before\nerror after post\nexit 1\nterminate resolved 1\n', true],
    [terminate, 'error after post\nmessage before\nexit 1\nterminate resolved 1\n', true],
    [terminate, 'error after post\nexit 1\nterminate resolved 1\n', false],
    [terminate, 'message before\nexit 1\nerror after post\nterminate resolved 1\n', false],
    [terminate, 'exit 1\nterminate resolved 1\n', false],
    [listeners, [error, message, ...rest].join(''), true],
    [listeners, [message, ...rest].join(''), false],
    [listeners, [message, rest[0], error, ...rest.slice(1)].join(''), false],
  ])('COI %s: Node giving %j passes: %s', (name, stdout, passes) => {
    const verdict = () =>
      nodeFileVerdict(expect, 'COI', {
        program: program(name),
        expected: { ...coi(name), stdout },
        actual: coi(name),
      });
    if (passes) expect(verdict).not.toThrow();
    else expect(verdict).toThrow(`${name}: live Node keeps its race's invariant`);
  });
  // rifty races there too (pin "invariant"): each of Node's answers passes, a regression fails.
  it.each([
    ['message before\nexit 1\nterminate resolved 1\n', true],
    ['message before\nerror after post\nexit 1\nterminate resolved 1\n', true],
    ['error after post\nmessage before\nexit 1\nterminate resolved 1\n', true],
    ['message before\nterminate resolved 1\n', false], // no 'exit'
    ['message before\nexit 1\n', false], // terminate() never settles
    ['message before\nterminate resolved 1\nexit 1\n', false], // settles before 'exit'
    ['error after post\nexit 1\nterminate resolved 1\n', false], // message lost
    ['message before\nexit 1\nerror after post\nterminate resolved 1\n', false], // 'error' after 'exit'
    ['message before\nexit 0\nterminate resolved 0\n', false], // the cut's code lost
  ])('COI terminate race: rifty giving %j passes: %s', (stdout, passes) => {
    const verdict = () =>
      nodeFileVerdict(expect, 'COI', {
        program: program(terminate),
        expected: terminateNode,
        actual: { ...terminateNode, stdout },
      });
    if (passes) expect(verdict).not.toThrow();
    else expect(verdict).toThrow(`${terminate}: rifty keeps its race's invariant`);
  });
  it.each([
    ['stderr', { stderr: 'Error: after post\n' }],
    ['status', { exitCode: 1 }],
  ])('COI %s: rifty with another %s fails', (what, drift) => {
    const verdict = () =>
      nodeFileVerdict(expect, 'COI', {
        program: program(terminate),
        expected: terminateNode,
        actual: { ...terminateNode, ...drift },
      });
    expect(verdict).toThrow(`${terminate} ${what} vs Node`);
  });
  it('pin "invariant" on a row Node does not race throws', () => {
    expect(nodeFilePins.COI[terminate]).toEqual('invariant');
    const name = 'fs-signal-too-late-write-immediate';
    const verdict = () =>
      nodeFileVerdict(expect, 'COI', {
        program: { ...program(name), name: terminate, nodeStdout: undefined },
        expected: pinned(name),
        actual: pinned(name),
      });
    expect(verdict).toThrow('pinned "invariant" without one');
  });
  it('a pinned row without it fails', () => {
    const name = 'fs-signal-too-late-write-immediate';
    const row = { ...program(name), nodeStdout: undefined };
    expect(row.nodeInvariant).toBeUndefined();
    const verdict = () =>
      nodeFileVerdict(expect, 'no-COI', {
        program: row,
        expected: pinned(name),
        actual: pinned(name),
      });
    expect(verdict).toThrow(/pinned row equals Node/u);
  });
});

const everyHost = [
  ...entryPrograms,
  ...fatalPrograms,
  ...stackHookPrograms,
  ...stackHookFatalPrograms,
  ...stackHookRealmPrograms,
];
it.each([
  ['no-COI', [...everyHost.filter(({ name }) => !noCoiNeverEnding.has(name)), ...builtinPrograms]],
  ['COI', [...everyHost, ...builtinPrograms, ...coiBuiltinPrograms]],
  ['isolate', everyHost],
] as const)('%s: each pin names a program', (host, programs) => {
  const names = new Set(programs.map(({ name }) => name));
  expect(Object.keys(nodeFilePins[host]).filter((name) => !names.has(name))).toEqual([]);
});
