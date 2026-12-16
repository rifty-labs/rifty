const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');

function* sequences(prefix = '') {
  if (prefix) yield prefix;
  if (prefix.length < 4) {
    for (const op of 'PRN2LIX') yield* sequences(prefix + op);
  }
}

function program(p, seq, ready) {
  const events = [];
  const readable = () => {
    const b = p.read();
    events.push(b ? `L=${b}` : 'L=-');
  };
  let first = true;
  p.on('end', () => events.push('end'));
  p.on('close', () => events.push('close'));
  p.on('error', (e) => events.push(`error=${e.code}`));
  p.on('data', (chunk) => {
    events.push(`data=${chunk}`);
    if (!first) return;
    first = false;
    for (const op of seq) {
      if (op === 'P') p.pause();
      if (op === 'R') p.resume();
      if (op === 'N' || op === '2') {
        const b = op === 'N' ? p.read() : p.read(2);
        events.push(`${op}=${b || '-'}`);
      }
      if (op === 'L') p.on('readable', readable);
      if (op === 'X') p.removeListener('readable', readable);
      if (op === 'I')
        (async () => {
          for await (const b of p) events.push(`I=${b}`);
          events.push('done');
        })().catch((e) => events.push(`error=${e.code}`));
    }
    ready();
  });
  return events;
}

const writers = ['open', 'tail', 'eof'];
function record(events, status) {
  const bytes = events
    .filter((x) => x.startsWith('data='))
    .map((x) => x.slice(5))
    .join('');
  return { bytes, end: events.filter((x) => x === 'end').length, status, events: events.join(' ') };
}
module.exports = { program, sequences, writers, record };
if (require.main === module) {
  assert.equal(process.version, 'v24.16.0');
  if (process.argv[2] === 'child') {
    let held = false;
    const events = program(process.stdin, process.argv[3], () => {
      process.stdout.write('ready\n');
      setTimeout(() => {
        held = true;
        process.exit(0);
      }, 300).unref();
    });
    process.on('exit', () =>
      require('node:fs').writeSync(
        1,
        `${JSON.stringify(record(events, held ? 'held' : 'exit'))}\n`,
      ),
    );
  } else {
    const cases = [...sequences()].flatMap((seq) => writers.map((writer) => [seq, writer]));
    const run = async () => {
      while (cases.length) {
        const [seq, writer] = cases.shift();
        const c = spawn(process.execPath, [__filename, 'child', seq]);
        let out = '';
        let err = '';
        let sent = false;
        c.stdout.on('data', (b) => {
          out += b;
          if (!sent && out.includes('\n')) {
            sent = true;
            if (writer !== 'open') c.stdin.end(writer === 'tail' ? 'abc' : '');
          }
        });
        c.stdin.on('error', (e) => {
          if (!['EPIPE', 'ECONNRESET'].includes(e.code)) throw e;
        });
        c.stderr.on('data', (b) => {
          err += b;
        });
        c.stdin.write('P');
        const code = await new Promise((r) => c.on('close', r));
        assert.equal(code, 0, err);
        assert.equal(out.split('\n')[0], 'ready');
        console.log(JSON.stringify({ seq, writer, ...JSON.parse(out.split('\n')[1]) }));
      }
    };
    Promise.all(Array.from({ length: 12 }, run)).catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
  }
}
