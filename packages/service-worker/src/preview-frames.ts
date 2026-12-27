/// <reference lib="webworker" />
/**
 * Which clients show a program's page, and at which port (ADR-0097, ADR-0690).
 *
 * A preview page shows no prefix, so neither its requests nor their referrer name the port. What
 * does: the client id the SW gave the document, kept over a SW restart; the client's creation URL,
 * for the first document of a frame; for a browsing context that has no client yet, the page that
 * opened it.
 */

import {
  PREVIEW_CHILD_CLAIM,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LISTENS,
  type PreviewOpenerQuestion,
  parsePreviewPath,
} from '@riftydev/io';

export interface PreviewFrame {
  readonly port: number;
  readonly copiedTopLevel: boolean;
}

interface KnownClient {
  readonly kind: PreviewFrame | 'host';
  readonly at: number;
  /**
   * Its script answers questions: a JSON page, one whose CSP blocks the script, a hung one do not.
   * Undefined after a SW restart: only asking tells.
   */
  readonly listens: boolean | undefined;
}

/** A navigation the pages are asked about waits this long, then belongs to the host. */
export const PREVIEW_OPENER_TIMEOUT_MS = 3_000;

/** One record: the pages by client id. The SW is stopped after 30 s without an event. */
const STORE = 'rifty-preview-frames';
const RECORD = '/rifty-preview-frames.json';

const PRUNE_ABOVE = 256;
/** `clients` lists no document before it commits: a younger entry is not a dead one. */
const COMMIT_GRACE_MS = 60_000;

const isNameless = (client: Client): boolean => !client.url || client.url.startsWith('about:');

export class PreviewFrames {
  readonly #scope: ServiceWorkerGlobalScope;
  readonly #previewPrefix: string;
  readonly #known = new Map<string, KnownClient>();
  /** The page asked under a token: a child's claim names the token, never a port. */
  readonly #asked = new Map<string, PreviewFrame>();
  #pruning = false;
  /** Pages of the SW's previous run live on, so the host's bridges are about to announce themselves. */
  restarted = false;
  /** Until the pages of the SW's previous run are known again. */
  restoring: Promise<void> | undefined;

  constructor(scope: ServiceWorkerGlobalScope, previewPrefix: string) {
    this.#scope = scope;
    this.#previewPrefix = previewPrefix;
    void this.restore();
  }

  /** Before any answer of this SW: as it starts, and as it takes the pages of the one before it over. */
  restore(): Promise<void> {
    const restoring = this.#restore().finally(() => {
      if (this.restoring === restoring) this.restoring = undefined;
    });
    this.restoring = restoring;
    return restoring;
  }

  /** No page of a program is open: whoever asks is the host's. */
  get none(): boolean {
    if (this.restoring) return false;
    for (const { kind } of this.#known.values()) if (kind !== 'host') return false;
    return true;
  }

  get(clientId: string): PreviewFrame | 'host' | undefined {
    return this.#known.get(clientId)?.kind;
  }

  set(clientId: string, kind: PreviewFrame | 'host', listens?: boolean): void {
    if (clientId === '') return;
    this.#known.set(clientId, { kind, at: Date.now(), listens });
    if (this.#known.size > PRUNE_ABOVE) void this.#prune();
  }

  /** ADR-0160: such a client owns no bridge. A promise while the SW's previous run is read back. */
  isPreviewDocument(clientId: string, url?: string): boolean | Promise<boolean> {
    const kind = this.get(clientId);
    if ((kind !== undefined && kind !== 'host') || this.#portAt(url) !== undefined) return true;
    return this.restoring?.then(() => this.isPreviewDocument(clientId, url)) ?? false;
  }

  /** Keeps the known pages for the SW's next run; the event waits for it, its answer does not. */
  async save(): Promise<void> {
    await this.restoring;
    try {
      const store = await this.#scope.caches.open(STORE);
      // Read as it is written: of two saves at once the last one written knows both pages.
      const pages = [...this.#known].flatMap(([id, { kind }]) =>
        kind === 'host' ? [] : [[id, kind]],
      );
      await store.put(RECORD, Response.json(pages));
    } catch (error) {
      console.warn('[rifty/service-worker] preview pages are not kept over a restart', error);
    }
  }

  async #restore(): Promise<void> {
    let pages = new Map<string, PreviewFrame>();
    try {
      const record = await (await this.#scope.caches.open(STORE)).match(RECORD);
      if (record) pages = new Map(await record.json());
    } catch (error) {
      console.warn('[rifty/service-worker] preview pages of the last run are not known', error);
    }
    const clients = await this.#scope.clients.matchAll({ type: 'all', includeUncontrolled: true });
    for (const client of clients) {
      const frame = pages.get(client.id) ?? this.#frameOf(client);
      if (frame) {
        this.restarted = true;
        if (typeof this.get(client.id) !== 'object') this.set(client.id, frame);
      } else if (!isNameless(client)) this.set(client.id, 'host');
    }
  }

  /** The frame of a request whose client the SW has not seen, or null: the host's. */
  async identify({ clientId, request }: FetchEvent): Promise<PreviewFrame | null> {
    await this.restoring;
    const client = clientId === '' ? undefined : await this.#scope.clients.get(clientId);
    let frame = client === undefined ? null : this.#frameOf(client);
    const nameless = client !== undefined && isNameless(client);
    const navigates = request.mode === 'navigate';
    if (frame === null && (nameless || (client === undefined && navigates))) {
      const opener = await this.#ask({
        navigation: navigates
          ? {
              url: request.url,
              newWindow: request.destination === 'document',
            }
          : null,
        nameless,
      });
      const claimed = this.get(clientId);
      frame = claimed === undefined || claimed === 'host' ? opener : claimed;
    }
    if (this.get(clientId) === undefined) this.set(clientId, frame ?? 'host');
    return frame;
  }

  readonly onMessage = (event: ExtendableMessageEvent): void => {
    const data = event.data as { type?: unknown; token?: unknown } | null;
    const source = event.source as Client | null;
    if (!source?.id) return;
    if (data?.type === PREVIEW_PAGE_LISTENS) {
      this.#listens(source);
    } else if (data?.type === PREVIEW_CHILD_CLAIM && typeof data.token === 'string') {
      // The child itself sends it; a client with an address has no parent to be claimed by.
      const frame = this.#asked.get(data.token);
      if (frame && isNameless(source)) this.set(source.id, frame, false);
      event.ports[0]?.postMessage(null);
    }
  };

  #listens(client: Client): void {
    const frame = this.#frameOf(client);
    if (frame) this.set(client.id, frame, true);
  }

  #portAt(url: string | undefined): number | undefined {
    if (!url?.startsWith(`${this.#scope.location?.origin}/`)) return undefined;
    return parsePreviewPath(new URL(url).pathname, this.#previewPrefix)?.port;
  }

  #frameOf(client: Client): PreviewFrame | null {
    const kind = this.get(client.id);
    if (kind !== undefined) return kind === 'host' ? null : kind;
    const port = this.#portAt(client.url);
    return port === undefined ? null : { port, copiedTopLevel: client.frameType === 'top-level' };
  }

  /** The first page that says yes; null when all say no, or none has by the deadline. */
  async #ask(question: PreviewOpenerQuestion): Promise<PreviewFrame | null> {
    const waiting = new Set<string>();
    const pages: { client: Client; frame: PreviewFrame }[] = [];
    for (const client of await this.#scope.clients.matchAll({ type: 'window' })) {
      const frame = this.#frameOf(client);
      // Known and silent: no script yet, so it opened nothing, or none that answers.
      if (frame && this.#known.get(client.id)?.listens !== false) pages.push({ client, frame });
    }
    if (pages.length === 0) return null;
    const tokens: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<PreviewFrame | null>((resolve) => {
        timer = setTimeout(() => {
          console.warn(
            `[rifty/service-worker] ${waiting.size} preview page(s) did not answer in ${PREVIEW_OPENER_TIMEOUT_MS} ms; ${
              question.navigation?.url ?? 'a request of an about: document'
            } goes to the host`,
          );
          // Not waited for again until it answers.
          for (const { client, frame } of pages)
            if (waiting.has(client.id)) this.set(client.id, frame, false);
          resolve(null);
        }, PREVIEW_OPENER_TIMEOUT_MS);
        for (const { client, frame } of pages) {
          const token = crypto.randomUUID();
          const { port1, port2 } = new MessageChannel();
          tokens.push(token);
          this.#asked.set(token, frame);
          waiting.add(client.id);
          port1.onmessage = ({ data }: MessageEvent<unknown>): void => {
            port1.close();
            waiting.delete(client.id);
            this.#listens(client);
            if (data === true) resolve(frame);
            else if (waiting.size === 0) resolve(null);
          };
          client.postMessage({ type: PREVIEW_OPENER_ASK, token, ...question }, [port2]);
        }
      });
    } finally {
      clearTimeout(timer);
      for (const token of tokens) this.#asked.delete(token);
    }
  }

  async #prune(): Promise<void> {
    if (this.#pruning) return;
    this.#pruning = true;
    try {
      const live = new Set((await this.#scope.clients.matchAll({ type: 'all' })).map((c) => c.id));
      const before = Date.now() - COMMIT_GRACE_MS;
      for (const [id, { at }] of this.#known)
        if (at < before && !live.has(id)) this.#known.delete(id);
    } finally {
      this.#pruning = false;
    }
  }
}
