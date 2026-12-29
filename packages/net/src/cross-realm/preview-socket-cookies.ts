/**
 * The cookies of a page's `WebSocket` (ADR-0732). Its `open` goes to the server and to the host's page at
 * once; the host passes it on with `Cookie`, and only that one the server takes.
 */
import { openHostBroadcastChannel, ownTarget } from '@riftydev/io';
import type { WebSocketBridgeFrame } from '../http/upgrade-socket.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import type { PreviewCookies } from './preview-cookies.ts';

/** For the pages of `port`, until the returned call. */
export function passSockets(port: number, cookies: PreviewCookies): () => void {
  const channel = openHostBroadcastChannel(portChannelNameForPort(port));
  const { handshakes } = cookies;
  ownTarget(channel).addEventListener(
    'message',
    ({ data: frame }: MessageEvent<WebSocketBridgeFrame>) => {
      const { type, cid, url, headers, data } = frame;
      // A program's says so itself; the global `WebSocket` of a program has no headers.
      const ofPage = !frame.passed;
      const socket = handshakes.get(cid);
      // Of one it does not know, it asks for the `open` again: a debugger's pause loses messages.
      if (type === 'probe' && ofPage)
        channel.postMessage(socket ? { ...frame, passed: true } : { type: 'host', cid });
      else if (type === 'open' && ofPage && !socket && headers && url) {
        const { hostname, pathname } = new URL(url);
        // 127.0.0.1 is another host: it has none of these.
        const path = hostname === 'localhost' ? pathname : undefined;
        const cookie = path && cookies.get(path);
        handshakes.set(cid, { path, head: '' });
        const passed = cookie ? [...headers, 'Cookie', cookie] : headers;
        channel.postMessage({ ...frame, headers: passed, passed: true });
      } else if (!socket) return;
      else if (type === 'open-ack') keep(cid, socket.path, String(data));
      else if (type === 'reply') {
        // Of a handshake it refuses, Chromium keeps those of a 401 alone.
        if (typeof data === 'string') return void handshakes.delete(cid);
        // A body may follow in the same piece, of any length.
        socket.head += String.fromCharCode(...(data as Uint8Array).subarray(0, 65_536));
        const [head, end] = socket.head.split('\r\n\r\n', 2) as [string, string?];
        const status = 'HTTP/1.1 401';
        if (!head.startsWith(status.slice(0, head.length))) handshakes.delete(cid);
        else if (end !== undefined) keep(cid, socket.path, head);
      } else if (type === 'close' && (frame.from === 'server' || frame.code === 1006)) {
        handshakes.delete(cid);
        // The page's own can come to the server before the `open` it ends.
        if (frame.from === 'client') channel.postMessage(frame);
      }
    },
  );
  const keep = (cid: string, path: string | undefined, head: string): void => {
    handshakes.delete(cid);
    if (path === undefined) return;
    const lines = head.split('\r\n').map((line) => line.split(/:(.*)/s, 2) as [string, string]);
    cookies.take(lines, path);
  };
  // The pages that asked before it was here ask again.
  channel.postMessage({ type: 'host', cid: '' } satisfies WebSocketBridgeFrame);
  return () => channel.close();
}
