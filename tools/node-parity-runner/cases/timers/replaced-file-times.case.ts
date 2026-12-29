import type { ParityCase } from '../../src/types.ts';
import { WASI_POLL_JS } from '../wasi/poll-guest.ts';

// Under a test's fake clock the machine's still stamps files and answers WASI, whose sleep ends.
export default {
  // The guest's own `process`.
  stdin: [],
  patchesSharedRealm: true,
  setup: { files: { 'project/file.txt': 'x' } },
  cwd: '/project',
  code: `
    ${WASI_POLL_JS}
    const fs = require('node:fs');
    const real = { performance: performance.now, Date: Date.now };
    const now = performance.now.bind(performance);
    const today = Date.now() - 60_000;
    let read = 0;
    // A clock that stands: a loop that waits for it ends in this throw.
    performance.now = () => { if (++read > 500) throw new Error('waits for the fake clock'); return 0; };
    Date.now = () => 0;
    const tell = (name, run) => { read = 0; try { console.log(name, run()); } catch (error) { console.log(name, error.message); } };
    const recent = (ms) => (ms >= today ? 'the machine' : 'the fake');
    tell('writeFile', () => { fs.writeFileSync('new.txt', 'a'); const s = fs.statSync('new.txt'); return [s.mtimeMs, s.ctimeMs, s.birthtimeMs].map(recent).join(); });
    tell('mkdir', () => { fs.mkdirSync('dir'); return recent(fs.statSync('dir').mtimeMs); });
    tell('append', () => { fs.appendFileSync('file.txt', 'a'); return recent(fs.statSync('file.txt').mtimeMs); });
    tell('utimes ctime', () => { fs.utimesSync('new.txt', 1, 1); const s = fs.statSync('new.txt'); return s.mtimeMs + ' ' + recent(s.ctimeMs); });
    tell('wasi wall clock', () => { calls.clock_time_get(0, 0n, 9000); return recent(Number(view.getBigUint64(9000, true)) / 1e6); });
    tell('wasi monotonic', () => { calls.clock_time_get(1, 0n, 9000); return view.getBigUint64(9000, true) > 0n ? 'goes on' : 'stands'; });
    tell('wasi sleep', () => { const from = now(); const answer = JSON.stringify(poll([{ clock: 1, ms: 40 }])); return answer + ' ' + (now() - from >= 39); });
    tell('_toUnixTimestamp', () => recent(fs._toUnixTimestamp(-1) * 1000));
    const HostDate = Date;
    const date = new Date(5000);
    globalThis.Date = class extends HostDate { constructor() { super(0); } };
    tell('dates of before', () => { fs.utimesSync('new.txt', date, date); return fs.statSync('new.txt').mtimeMs + ' ' + fs._toUnixTimestamp(date); });
    tell('dates of a stat', () => { const s = fs.statSync('file.txt'); return [s.mtime.getTime() === Math.round(s.mtimeMs), s.mtime instanceof HostDate, s.mtime instanceof Date].join(); });
    globalThis.Date = class extends HostDate { getTime() { return 0; } };
    const later = new Date(7000);
    tell('a date with a getTime of its own', () => { fs.utimesSync('new.txt', later, later); return fs.statSync('new.txt').mtimeMs + ' ' + fs._toUnixTimestamp(later); });
    globalThis.Date = HostDate;
    performance.now = real.performance;
    Date.now = real.Date;
  `,
} satisfies ParityCase;
