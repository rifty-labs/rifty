/** The host's git over smart HTTP, inside rifty's in-process network. */
import { Buffer } from 'node:buffer';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHttpServer } from '@riftydev/net';

function gitHttpBackendAvailable(): boolean {
  try {
    const execPath = execFileSync('git', ['--exec-path']).toString().trim();
    return existsSync(join(execPath, 'git-http-backend'));
  } catch {
    return false;
  }
}

export const AVAILABLE = gitHttpBackendAvailable();
if (!AVAILABLE) console.warn('[shell git integration] SKIPPED: git-http-backend unavailable');

type VirtualServer = ReturnType<typeof createHttpServer>;

/** Spawns the CGI; `bodyAfter` defers the bridge's request-body write until it settles. */
type CgiLauncher = (env: NodeJS.ProcessEnv) => {
  readonly cgi: ChildProcess;
  readonly bodyAfter?: Promise<void>;
};

const gitHttpBackend: CgiLauncher = (env) => ({ cgi: spawn('git', ['http-backend'], { env }) });

/**
 * Adverse order CI hit (EPIPE at `cgi.stdin.end`): git drops stdin — a GET never reads it —
 * before the bridge writes the body. The wrapper closes fd 0, signals on stderr, and stays
 * alive on fd 3 until the write is done, so the pipe's peer is gone but Node has not reaped it.
 */
export const stdinClosedBeforeBody: CgiLauncher = (env) => {
  if (env.REQUEST_METHOD !== 'GET') return gitHttpBackend(env);
  const cgi = spawn('sh', ['-c', 'exec 0<&-; printf r >&2; git http-backend; read _ <&3'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const hold = cgi.stdio[3] as NodeJS.WritableStream;
  cgi.stdin?.once('close', () => hold.end());
  const bodyAfter = new Promise<void>((resolve) => cgi.stderr?.once('data', () => resolve()));
  return { cgi, bodyAfter };
};

/** What the bridge saw on CGI stdin: deferred body writes, EPIPEs, any other write error. */
export interface StdinLedger {
  deferred: number;
  epipe: number;
  readonly faults: Error[];
}

/** Bridge rifty's in-process HTTP namespace to the real Git CGI. */
export function startGitServer(
  projectRoot: string,
  launch: CgiLauncher = gitHttpBackend,
): Promise<{ server: VirtualServer; port: number; stdin: StdinLedger }> {
  const ledger: StdinLedger = { deferred: 0, epipe: 0, faults: [] };
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: unknown) => {
      if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      }
    });
    req.on('error', () => {
      res.statusCode = 500;
      res.end();
    });
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      const body = Buffer.concat(chunks);
      const { cgi, bodyAfter } = launch({
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.searchParams.toString(),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        CONTENT_LENGTH: String(body.byteLength),
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      });
      const stdin = cgi.stdin;
      const stdout = cgi.stdout;
      if (!stdin || !stdout) throw new Error('CGI spawned without stdio pipes');
      // As a CGI server (Apache mod_cgi: any stdin write error is "script stopped reading"): git
      // decides whether it reads the body — a GET never does — and its stdout stays the response.
      // EPIPE is that choice; any other error is a bridge fault, recorded for the test to refuse.
      stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE') ledger.epipe += 1;
        else ledger.faults.push(error);
      });
      if (bodyAfter) {
        ledger.deferred += 1;
        void bodyAfter.then(() => stdin.end(body));
      } else stdin.end(body);

      let buffered = Buffer.alloc(0);
      let parsed = false;
      stdout.on('data', (chunk: Buffer) => {
        if (parsed) {
          res.write(chunk);
          return;
        }
        buffered = Buffer.concat([buffered, chunk]);
        const crlf = buffered.indexOf('\r\n\r\n');
        const lf = crlf === -1 ? buffered.indexOf('\n\n') : -1;
        const separator = crlf === -1 ? lf : crlf;
        if (separator === -1) return;
        const separatorLength = crlf === -1 ? 2 : 4;
        const head = buffered.subarray(0, separator).toString('utf8');
        const responseBody = buffered.subarray(separator + separatorLength);
        for (const line of head.split(/\r?\n/)) {
          const colon = line.indexOf(':');
          if (colon === -1) continue;
          const name = line.slice(0, colon);
          const value = line.slice(colon + 1).trim();
          if (name.toLowerCase() === 'status') {
            res.statusCode = Number.parseInt(value, 10) || 200;
          } else {
            res.setHeader(name, value);
          }
        }
        parsed = true;
        if (responseBody.byteLength > 0) res.write(responseBody);
      });
      stdout.on('end', () => res.end());
      cgi.on('error', () => {
        res.statusCode = 500;
        res.end();
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, () => {
      server.off('error', reject);
      const port = server.address()?.port;
      if (port === undefined) {
        reject(new Error('virtual HTTP server did not bind'));
        return;
      }
      resolve({ server, port, stdin: ledger });
    });
  });
}
