'use strict';
// Shared live-Node oracle for the 24 lifecycle hazards and the guest boundaries.
const stream = require('node:stream');
const streamPromises = require('node:stream/promises');
const streamConsumers = require('node:stream/consumers');
const { finished, addAbortSignal } = stream;

const e2s = (e) => {
  if (!e) return String(e);
  if (e.code) return `${e.name}:${e.code}`;
  if (e.feature) return `${e.name}:${e.feature}`;
  return `${e.name}:${String(e.message || '').slice(0, 80)}`;
};

const enc = new TextEncoder();
const dec = new TextDecoder();

function makeBytesRS(chunks, delayMs = 0) {
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      if (i < chunks.length) {
        controller.enqueue(typeof chunks[i] === 'string' ? enc.encode(chunks[i]) : chunks[i]);
        i++;
      } else {
        controller.close();
      }
    },
  });
}

function makeCollectWS() {
  const parts = [];
  const ws = new WritableStream({
    write(chunk) {
      parts.push(typeof chunk === 'string' ? chunk : dec.decode(chunk));
    },
  });
  return { ws, text: () => parts.join('') };
}

function finishedPromise(s) {
  return new Promise((resolve) => {
    try {
      finished(s, (err) => resolve(err ? `err:${e2s(err)}` : 'ok'));
    } catch (err) {
      resolve(`sync-threw:${e2s(err)}`);
    }
  });
}

async function main() {
  const rows = {};
  async function run(name, task) {
    rows[name] = await task();
  }
  await run('fin_rs_getReader', async () => {
    const rs = makeBytesRS(['a', 'b'], 5);
    const fin = finishedPromise(rs);
    const r = rs.getReader();
    let s = '';
    while (true) {
      const { done, value } = await r.read();
      if (done) break;
      s += dec.decode(value);
    }
    return `${await fin}:${s}`;
  });

  await run('fin_rs_for_await', async () => {
    const rs = makeBytesRS(['a', 'b'], 5);
    const fin = finishedPromise(rs);
    let s = '';
    for await (const c of rs) s += dec.decode(c);
    return `${await fin}:${s}`;
  });

  await run('fin_rs_pipeTo', async () => {
    const rs = makeBytesRS(['p', 't'], 5);
    const { ws, text } = makeCollectWS();
    const fin = finishedPromise(rs);
    await rs.pipeTo(ws);
    return `${await fin}:${text()}`;
  });

  await run('fin_rs_pipeThrough', async () => {
    const rs = makeBytesRS(['p', 'h'], 5);
    const ts = new TransformStream();
    const fin = finishedPromise(rs);
    const out = rs.pipeThrough(ts);
    let s = '';
    for await (const c of out) s += dec.decode(c);
    return `${await fin}:${s}`;
  });

  await run('fin_rs_tee', async () => {
    const rs = makeBytesRS(['t', 'e'], 5);
    const fin = finishedPromise(rs);
    const [b1, b2] = rs.tee();
    const read = async (st) => {
      let s = '';
      for await (const c of st) s += dec.decode(c);
      return s;
    };
    const [s1, s2] = await Promise.all([read(b1), read(b2)]);
    return `${await fin}:${s1}|${s2}`;
  });

  await run('fin_rs_close_no_reader_before', async () => {
    const rs = new ReadableStream({
      start(c) {
        c.close();
      },
    });
    return await finishedPromise(rs);
  });

  await run('fin_rs_close_no_reader_after', async () => {
    let ctrl;
    const rs = new ReadableStream({
      start(c) {
        ctrl = c;
      },
    });
    const fin = finishedPromise(rs);
    setTimeout(() => ctrl.close(), 15);
    return await fin;
  });

  await run('fin_rs_error_no_reader_before', async () => {
    const rs = new ReadableStream({
      start(c) {
        c.error(new Error('pre-err'));
      },
    });
    return await finishedPromise(rs);
  });

  await run('fin_rs_error_no_reader_after', async () => {
    let ctrl;
    const rs = new ReadableStream({
      start(c) {
        ctrl = c;
      },
    });
    const fin = finishedPromise(rs);
    setTimeout(() => ctrl.error(new Error('post-err')), 15);
    return await fin;
  });

  await run('fin_rs_already_locked', async () => {
    const rs = makeBytesRS(['lk'], 5);
    const reader = rs.getReader();
    const fin = finishedPromise(rs);
    let s = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      s += dec.decode(value);
    }
    return `${await fin}:${s}`;
  });

  await run('fin_rs_cancel', async () => {
    const rs = new ReadableStream({ start() {} });
    const fin = finishedPromise(rs);
    await rs.cancel('bye');
    return await fin;
  });

  await run('fin_ws_getWriter_close', async () => {
    const { ws, text } = makeCollectWS();
    const fin = finishedPromise(ws);
    const w = ws.getWriter();
    await w.write('ok');
    await w.close();
    return `${await fin}:${text()}`;
  });

  await run('fin_ws_direct_close', async () => {
    const { ws } = makeCollectWS();
    const fin = finishedPromise(ws);
    await ws.close();
    return await fin;
  });

  await run('fin_ws_direct_abort', async () => {
    const { ws } = makeCollectWS();
    const fin = finishedPromise(ws);
    await ws.abort(new Error('ws-ab'));
    return await fin;
  });

  await run('fin_ws_error_no_writer', async () => {
    let ctrl;
    const ws = new WritableStream({
      start(c) {
        ctrl = c;
      },
    });
    const fin = finishedPromise(ws);
    setTimeout(() => ctrl.error(new Error('ws-ctrl-err')), 15);
    return await fin;
  });

  await run('fin_ws_pipeTo', async () => {
    const rs = makeBytesRS(['wp'], 5);
    const { ws, text } = makeCollectWS();
    const fin = finishedPromise(ws);
    await rs.pipeTo(ws);
    return `${await fin}:${text()}`;
  });

  await run('predicates_errored_sync', () => {
    const rs = new ReadableStream({
      start(c) {
        c.error(new Error('boom'));
      },
    });
    return [stream.isReadable(rs), stream.isDisturbed(rs), stream.isErrored(rs)].join(',');
  });

  await run('predicates_closed_sync', () => {
    const rs = new ReadableStream({
      start(c) {
        c.close();
      },
    });
    return [stream.isReadable(rs), stream.isDisturbed(rs), stream.isErrored(rs)].join(',');
  });

  await run('predicates_ws_errored_sync', () => {
    const ws = new WritableStream({
      start(c) {
        c.error(new Error('w-boom'));
      },
    });
    return [stream.isWritable(ws), stream.isErrored(ws)].join(',');
  });

  await run('predicates_ws_errored_after_tick', async () => {
    const ws = new WritableStream({
      start(c) {
        c.error(new Error('w-boom'));
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    return [stream.isWritable(ws), stream.isErrored(ws)].join(',');
  });

  await run('abort_locked_rs', async () => {
    const rs = new ReadableStream({ start() {} });
    const reader = rs.getReader();
    const ac = new AbortController();
    addAbortSignal(ac.signal, rs);
    const readP = reader.read().then(
      (r) => `resolved:${r.done}`,
      (e) => `rejected:${e2s(e)}`,
    );
    ac.abort('stop');
    return `${await readP},errored=${stream.isErrored(rs)}`;
  });

  await run('abort_locked_ws', async () => {
    const ws = new WritableStream({
      write() {
        return new Promise(() => {});
      },
    });
    const writer = ws.getWriter();
    const ac = new AbortController();
    addAbortSignal(ac.signal, ws);
    const closedP = writer.closed.then(
      () => 'resolved',
      (e) => `rejected:${e2s(e)}`,
    );
    ac.abort('stop');
    return `${await closedP},errored=${stream.isErrored(ws)}`;
  });

  await run('pipeline_all_web_ok', async () => {
    const ts = new TransformStream({
      transform(chunk, ctrl) {
        ctrl.enqueue(enc.encode(dec.decode(chunk).toUpperCase()));
      },
    });
    const { ws, text } = makeCollectWS();
    await streamPromises.pipeline(makeBytesRS(['a', 'b']), ts, ws);
    return `ok:${text()}`;
  });

  await run('pipeline_all_web_src_err', async () => {
    const rs = new ReadableStream({
      pull(c) {
        c.error(new Error('src-fail'));
      },
    });
    const ts = new TransformStream();
    const { ws } = makeCollectWS();
    try {
      await streamPromises.pipeline(rs, ts, ws);
      return 'silent-ok';
    } catch (e) {
      return `err:${e2s(e)}`;
    }
  });

  await run('boundary_new_response_rs', async () => {
    const rs = makeBytesRS(['resp-rs']);
    const res = new Response(rs);
    const inst = res.body instanceof ReadableStream;
    const txt = await res.text();
    return `inst=${inst},txt=${txt}`;
  });

  await run('boundary_new_request_rs', async () => {
    const rs = makeBytesRS(['req-rs']);
    const req = new Request('http://example.com/', { method: 'POST', duplex: 'half', body: rs });
    const inst = req.body instanceof ReadableStream;
    const txt = await req.text();
    return `inst=${inst},txt=${txt}`;
  });

  await run('boundary_blob_stream', async () => {
    const s = new Blob(['blob-data']).stream();
    const inst = s instanceof ReadableStream;
    const fin = finishedPromise(s);
    let txt = '';
    for await (const c of s) txt += dec.decode(c);
    return `inst=${inst},fin=${await fin},txt=${txt}`;
  });

  await run('boundary_new_response_blob', async () => {
    const res = new Response(new Blob(['resp-blob']));
    const inst = res.body instanceof ReadableStream;
    const txt = await res.text();
    return `inst=${inst},txt=${txt}`;
  });

  await run('boundary_compression_stream', async () => {
    const cs = new CompressionStream('gzip');
    const ds = new DecompressionStream('gzip');
    const inst = cs.readable instanceof ReadableStream && cs.writable instanceof WritableStream;
    const fin = finishedPromise(cs.readable);
    const out = makeBytesRS(['compress-me']).pipeThrough(cs).pipeThrough(ds);
    let txt = '';
    for await (const c of out) txt += dec.decode(c);
    return `inst=${inst},fin=${await fin},txt=${txt}`;
  });

  await run('boundary_text_streams', async () => {
    const tes = new TextEncoderStream();
    const tds = new TextDecoderStream();
    const inst = tes.readable instanceof ReadableStream && tds.writable instanceof WritableStream;
    const fin = finishedPromise(tds.readable);
    const src = new ReadableStream({
      start(c) {
        c.enqueue('hello-text');
        c.close();
      },
    });
    const out = src.pipeThrough(tes).pipeThrough(tds);
    let txt = '';
    for await (const c of out) txt += c;
    return `inst=${inst},fin=${await fin},txt=${txt}`;
  });

  await run('boundary_structured_clone_transfer', async () => {
    const rs = makeBytesRS(['sc-ok']);
    const cloned = structuredClone(rs, { transfer: [rs] });
    const inst = cloned instanceof ReadableStream;
    let txt = '';
    for await (const c of cloned) txt += dec.decode(c);
    return `inst=${inst},locked=${rs.locked},txt=${txt}`;
  });

  await run('boundary_message_port_transfer', async () => {
    const rs = makeBytesRS(['mp-ok']);
    const mc = new MessageChannel();
    const gotP = new Promise((resolve) => {
      mc.port2.onmessage = (ev) => resolve(ev.data);
    });
    mc.port1.postMessage(rs, [rs]);
    const recv = await gotP;
    const inst = recv instanceof ReadableStream;
    let txt = '';
    for await (const c of recv) txt += dec.decode(c);
    mc.port1.close();
    mc.port2.close();
    return `inst=${inst},locked=${rs.locked},txt=${txt}`;
  });

  await run('boundary_byob_byte_stream', async () => {
    const rs = new ReadableStream({
      type: 'bytes',
      pull(controller) {
        if (controller.byobRequest) {
          const view = controller.byobRequest.view;
          view[0] = 65;
          view[1] = 66;
          controller.byobRequest.respond(2);
          controller.close();
        } else {
          controller.enqueue(new Uint8Array([65, 66]));
          controller.close();
        }
      },
    });
    const reader = rs.getReader({ mode: 'byob' });
    const { value, done } = await reader.read(new Uint8Array(4));
    return `done=${done},bytes=${[...value].join(',')}`;
  });

  await run('boundary_mark_untransferable_byob', async () => {
    const { markAsUntransferable } = require('node:worker_threads');
    const rs = new ReadableStream({
      type: 'bytes',
      pull(c) {
        c.enqueue(new Uint8Array([1, 2]));
        c.close();
      },
    });
    const reader = rs.getReader({ mode: 'byob' });
    const buf = new Uint8Array(4);
    markAsUntransferable(buf.buffer);
    try {
      await reader.read(buf);
      return 'silent-allowed';
    } catch (e) {
      return `refused:${e2s(e)}`;
    }
  });

  await run('boundary_stream_consumers_text', async () => {
    const a = await streamConsumers.text(makeBytesRS(['sc-a']));
    const b = await streamConsumers.text(new Blob(['sc-b']).stream());
    return `ok:${a}|${b}`;
  });

  await run('transfer failure leaves sender usable', async () => {
    const r = new ReadableStream();
    const errors = [];
    for (const [value, transfer] of [
      [{ r }, []],
      [{ r }, [r, r]],
      [{ r, f() {} }, [r]],
    ]) {
      try {
        structuredClone(value, { transfer });
      } catch (e) {
        errors.push([e.name, r.locked]);
      }
    }
    const copy = structuredClone({ r, m: new Map([[r, r]]) }, { transfer: [r] });
    await copy.r.cancel();
    return [errors, copy.r === copy.m.get(copy.r)];
  });
  await run('web constructor identity and tags', async () =>
    Object.entries(require('node:stream/web'))
      .map(([name, ctor]) => [
        name,
        ctor === globalThis[name],
        ctor.name,
        ctor.prototype[Symbol.toStringTag],
      ])
      .sort(),
  );
  await run('transfer mixed with invalid entries', async () => {
    const rs = new ReadableStream();
    const { port1, port2 } = new MessageChannel();
    rs.constructor = null;
    const detached = new ArrayBuffer(8);
    structuredClone(detached, { transfer: [detached] });
    port2.close();
    const result = [];
    for (const send of [
      () => structuredClone(rs, { transfer: [rs, rs] }),
      () => structuredClone(rs, { transfer: [rs, detached] }),
      () => structuredClone(rs, { transfer: [rs, port2] }),
      () => port1.postMessage(rs, [rs, port1]),
    ]) {
      try {
        send();
      } catch (e) {
        result.push([e.name, e.message, rs.locked]);
      }
    }
    port1.close();
    return result;
  });
  await run('transferred writable sink error releases the process', async () => {
    const sink = new WritableStream({
      write() {
        throw new Error('sink failed');
      },
    });
    const writer = structuredClone(sink, { transfer: [sink] }).getWriter();
    const closed = writer.closed.catch((e) => e.message);
    await writer.write(1);
    return closed;
  });
  await run('BYOB newly marked buffer', async () => {
    const { markAsUntransferable } = require('node:worker_threads');
    let buf;
    const rs = new ReadableStream({
      type: 'bytes',
      pull(c) {
        const req = c.byobRequest;
        buf = req.view.buffer;
        markAsUntransferable(buf);
        req.respond(1);
      },
    });
    const reader = rs.getReader({ mode: 'byob' });
    const outcome = await reader.read(new Uint8Array(4)).then(
      () => 'read',
      (e) => e.name,
    );
    return [outcome, buf.byteLength];
  });
  await run('marked streams cannot be transferred', async () => {
    const { markAsUntransferable } = require('node:worker_threads');
    const errors = [];
    for (const s of [new ReadableStream(), new WritableStream(), new TransformStream()]) {
      markAsUntransferable(s);
      try {
        structuredClone(s, { transfer: [s] });
      } catch (e) {
        errors.push([e.name, e.message, s.locked ?? s.readable.locked]);
      }
    }
    return errors;
  });
  await run('explicit transfers precede implicit sides', async () => {
    const ts = new TransformStream();
    const r = new ReadableStream();
    const reader = r.getReader();
    try {
      structuredClone([ts, r], { transfer: [ts, r] });
    } catch (e) {
      return [e.name, e.message, ts.readable.locked, ts.writable.locked];
    } finally {
      reader.releaseLock();
    }
  });
  await run('transform transfer', async () => {
    const ts = new TransformStream();
    const [pair, r, w] = structuredClone([ts, ts.readable, ts.writable], { transfer: [ts] });
    const out = streamConsumers.text(pair.readable);
    await makeBytesRS(['ab', 'cd']).pipeTo(pair.writable);
    return [pair instanceof TransformStream, pair.readable === r, pair.writable === w, await out];
  });
  await run('writer pending', async () => {
    const writer = new WritableStream().getWriter();
    const ready = writer.ready;
    const closed = writer.closed.catch((e) => e.code);
    writer.releaseLock();
    await ready;
    return [await closed, await writer.ready.catch((e) => e.code)];
  });
  await run('undici response completion', async () => {
    // Observe fetchFinale at its last external call. Timing itself is outside this stream test.
    let report;
    const reported = new Promise((resolve) => {
      report = resolve;
    });
    const mark = performance.markResourceTiming;
    Object.defineProperty(performance, 'markResourceTiming', {
      configurable: true,
      value(...args) {
        report([args[1], args[6]]);
        return mark?.apply(performance, args);
      },
    });
    const { MockAgent, fetch } = require('undici');
    const dispatcher = new MockAgent();
    dispatcher.disableNetConnect();
    const origin = 'http://registry.test';
    dispatcher.get(origin).intercept({ path: '/body' }).reply(200, 'tarball');
    const response = await fetch(`${origin}/body`, { dispatcher });
    const clone = response.clone();
    const bytes = [];
    for await (const chunk of response.body) bytes.push(chunk);
    const text = await clone.text();
    await dispatcher.close();
    return [Buffer.concat(bytes).toString(), text, await reported];
  });
  console.log(`WEB|${JSON.stringify(rows)}`);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
