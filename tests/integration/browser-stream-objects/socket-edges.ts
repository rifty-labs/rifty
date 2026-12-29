// Each event carries destroyed / writableFinished / readableEnded.
export interface EdgeRow {
  events: string[];
  state: string;
  closed: boolean;
  reached: boolean;
}

// Only consulted after an exact comparison against two agreeing Node runs.
export function declaredEdge(id: string, row: EdgeRow): boolean {
  const [kind, edge, reader, action] = id.split('/');
  const [trigger, op, when] = action!.split(':');
  const trace = row.events.join(' ');
  const closed = (state: string) => row.closed && row.state === state && row.reached;
  const pending = !row.closed && !row.reached && row.state === '000';
  const draining = reader === 'flowing' || reader === 'readable';
  const timer = when === 'timer';
  const immediate = when === 'immediate';
  const late = trigger === 'late';

  // net/http-objects-stream-lifecycle: HTTP owns raw end. Timers can run on
  // either side of close, after destruction. A late listener sees destruction.
  if (kind === 'GET' || kind === 'POST') {
    if (edge === 'abort')
      return (
        row.closed &&
        !row.reached &&
        row.state === '100' &&
        trace === 'error:ECONNRESET@100 close@100'
      );
    if (!closed('110')) return false;
    const response = 'res.end@000 res.close@000';
    const finish = `${response} finish@${late ? '110' : '010'}`;
    const refusal = op === 'end' ? ' throw:http.socket.end' : '';
    if (timer || (late && immediate)) {
      return (
        trace === `${finish} act@110${refusal} close@110` ||
        trace === `${finish} close@110 act@110${refusal}`
      );
    }
    if (op !== 'end') return false;
    if (trigger === 'res.close' && !immediate)
      return trace === `${response} act@000${refusal} finish@010 close@110`;
    const at = when === 'sync' && !late ? '010' : '110';
    return trace === `${finish} act@${at}${refusal} close@110`;
  }
  // net/ws-bridge-close: no client FIN. Server end can close both directions.
  if (kind === 'server' && (edge === 'empty' || edge === 'bytes'))
    return pending && (edge === 'empty' ? trace === '' : draining && trace === 'data@000');
  if (edge === 'send') {
    if (!row.closed || row.state !== '110') return false;
    if (!row.reached)
      return (action === 'none' || trigger === 'end') && trace === 'finish@010 close@110';
    if ((immediate || timer) && trace === 'finish@010 close@110 act@110') return true;
    // Node has two orders for a timer against the peer's FIN: this one, and rarely `act` behind
    // `close` (2 of 240). Both runs can give the rare one.
    if (timer && trigger !== 'end' && op !== 'end')
      return trace === `finish@010 act@010${op === 'error' ? ' error:local@110' : ''} close@110`;
    return op === 'end' && trace === 'finish@010 act@010 close@110';
  }
  // net/http-objects-stream-lifecycle: local EOF and close can precede an
  // immediate that on Node runs before the next read or close phase.
  // An immediate that submits end() may outlast its zero-delay timer.
  // On Node that timer then runs before the shutdown callback in the next poll.
  if (
    edge === 'deferred' &&
    trigger === 'reply' &&
    timer &&
    trace.startsWith('close:1000@000 act@000 ')
  ) {
    if (op === 'end')
      return (
        closed('111') &&
        trace === 'close:1000@000 act@000 reply:ok@010 finish@010 end@011 close@111'
      );
    if (op === 'error')
      return (
        closed('100') && trace === 'close:1000@000 act@000 reply:ok@100 error:local@100 close@100'
      );
    return (
      closed('100') && trace === 'close:1000@000 act@000 reply:ERR_STREAM_DESTROYED@100 close@100'
    );
  }
  // After end(frame, cb), the following immediate can still deliver destroy(err).
  if (trigger === 'reply' && immediate) return false;
  const abandoned = kind === 'framed' && edge === 'abort';
  if ((kind === 'framed' && !abandoned) || edge === 'close' || edge === 'deferred') {
    const finish = kind === 'framed' ? 'finish@010' : 'close:1000@000 reply:ok@010 finish@010';
    if (closed('111') && (immediate || timer) && trace === `${finish} end@011 close@111 act@111`)
      return true;
    if (timer && trigger !== 'end') {
      if (op === 'end') return closed('111') && trace === `${finish} act@010 end@011 close@111`;
      return (
        closed('110') &&
        trace === `${finish} act@010${op === 'error' ? ' error:local@110' : ''} close@110`
      );
    }
    return (
      kind === 'framed' &&
      when === 'microtask' &&
      op === 'destroy' &&
      trigger !== 'end' &&
      closed('111') &&
      trace === 'finish@010 act@010 end@111 close@111'
    );
  }
  // The abort's end arrives in its own task: a timer can run before the close it causes.
  if (!(kind === 'client' ? immediate : abandoned && (immediate || timer))) return false;
  const fin = edge === 'bytes' ? 'data@000 end@001' : 'end@001';
  if (abandoned && timer && trigger === 'finish') {
    const error = op === 'error' ? ' error:local@111' : '';
    return closed('111') && trace === `${fin} finish@011 act@011${error} close@111`;
  }
  if (trigger === 'finish') return closed('111') && trace === `${fin} finish@011 close@111 act@111`;
  if (op === 'end') return closed('111') && trace === `${fin} act@001 finish@011 close@111`;
  return (
    closed('101') && trace === `${fin} act@001${op === 'error' ? ' error:local@101' : ''} close@101`
  );
}
