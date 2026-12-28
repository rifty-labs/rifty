import https from '@riftydev/net/https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadBuiltin } from '../../../packages/io/src/builtin-registry.ts';

const decoder = new TextDecoder();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('node:https — client request/get over fetch, TLS ceiling throws (ADR-0181)', () => {
  it('imports without throwing and exposes the request + ceiling surface', () => {
    expect(https).toBeDefined();
    expect(typeof https.createServer).toBe('function');
    expect(typeof https.request).toBe('function');
    expect(typeof https.get).toBe('function');
    expect(typeof https.Agent).toBe('function');
  });

  it('https.get routes an external https: request over the validated page fetch', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('body', { status: 200 }));

    const { statusCode, body } = await new Promise<{ statusCode: number; body: string }>(
      (resolve, reject) => {
        const req = https.get('https://example.com/x', (res) => {
          const chunks: string[] = [];
          res.on('data', (chunk) => chunks.push(decoder.decode(chunk as Uint8Array)));
          res.on('end', () => resolve({ statusCode: res.statusCode, body: chunks.join('') }));
          res.on('error', reject);
        });
        req.on('error', reject);
      },
    );

    expect(statusCode).toBe(200);
    expect(body).toBe('body');
    expect(new URL(String(fetchSpy.mock.calls[0]![0])).protocol).toBe('https:');
  });

  it('createServer throws NotImplementedError (no in-browser TLS server)', () => {
    try {
      https.createServer({});
      throw new Error('expected createServer to throw');
    } catch (err) {
      expect((err as Error).name).toBe('NotImplementedError');
      expect((err as Error).message).toContain('https.createServer');
      expect((err as Error).message).toContain('TLS termination');
    }
  });

  it('Agent constructs (its connection rides the transport: ADR-0600)', () => {
    expect(new https.Agent({ keepAlive: true })).toBeInstanceOf(https.Agent);
  });

  it("the program's own in place of node:tls's defaults are no defaults", async () => {
    await import('@riftydev/runtime-js');
    const tls = loadBuiltin('tls') as Record<string, unknown>;
    const { checkServerIdentity, DEFAULT_CIPHERS } = tls;
    const refusal = (options: object) =>
      new Promise<Error>((resolve) =>
        https.request('https://example.com/', options).once('error', resolve).end(),
      );
    vi.stubGlobal('fetch', () => Promise.reject(new Error('fetched')));
    try {
      const given = { checkServerIdentity: () => undefined, ciphers: 'AES128-SHA' };
      tls.checkServerIdentity = given.checkServerIdentity;
      tls.DEFAULT_CIPHERS = given.ciphers;
      for (const [name, value] of Object.entries(given))
        expect((await refusal({ [name]: value })).message).toContain(`node:https.${name}`);
      const own = { checkServerIdentity, ciphers: DEFAULT_CIPHERS };
      expect((await refusal(own)).message).toContain('fetched');
    } finally {
      Object.assign(tls, { checkServerIdentity, DEFAULT_CIPHERS });
    }
  });

  it("node:crypto's default ciphers are node:tls's, loaded or not", async () => {
    vi.resetModules();
    const { loadBuiltin: load } = await import(
      '../../../packages/runtime-js/src/builtins/index.ts'
    );
    const { constants } = load('crypto') as { constants: { defaultCipherList: string } };
    const { request } = (await import('@riftydev/net/https')).default;
    vi.stubGlobal('fetch', () => Promise.reject(new Error('fetched')));
    const refusal = await new Promise<Error>((resolve) =>
      request('https://example.com/', { ciphers: constants.defaultCipherList })
        .once('error', resolve)
        .end(),
    );
    expect(refusal.message).toContain('fetched');
  });

  it('a TLS control option (rejectUnauthorized:false) is a loud request error, never silently ignored', async () => {
    // Refused where Node connects (ADR-0600): the request's error, not a synchronous throw.
    const err = await new Promise<Error>((resolve) =>
      https
        .request({ hostname: 'example.com', rejectUnauthorized: false })
        .on('error', (e) => resolve(e as Error)),
    );
    expect(err.name).toBe('NotImplementedError');
    expect(err.message).toContain('rejectUnauthorized');
  });

  it('globalAgent is an https.Agent (Node `https.js:634`)', () => {
    expect(typeof https.globalAgent).toBe('object');
    expect(https.globalAgent).toBeTruthy();
    expect(() => https.globalAgent.maxSockets).not.toThrow();
    expect(https.globalAgent).toBeInstanceOf(https.Agent);
  });
});
