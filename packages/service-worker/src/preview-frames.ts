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
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  PREVIEW_RETURN_ASK,
  type PreviewOpenerQuestion,
  parsePreviewPath,
} from '@riftydev/io';

export interface PreviewFrame {
  readonly port: number;
  readonly copiedTopLevel: boolean;
}

/** A page's own part of its frame's history; no other frame has the key. */
interface HistoryEntry {
  readonly url: string;
  readonly key: string;
  /** The document that tells of it made it. */
  readonly own?: boolean;
  /** Whose page it is: a frame can go from one port of a project to another. */
  readonly port?: number;
}

interface KnownClient {
  readonly kind: PreviewFrame | 'host';
  readonly at: number;
  /**
   * Its script answers questions: a JSON page, one whose CSP blocks the script, a hung one do not.
   * Undefined for a page this SW did not serve: only asking tells.
   */
  readonly listens: boolean | undefined;
  /** Of its frame, as it loaded: "back" may lead to another port. */
  readonly history?: readonly HistoryEntry[] | undefined;
  /** It left its frame: its history, for "back" from another site. */
  readonly left?: readonly HistoryEntry[];
}

/** A navigation the pages are asked about waits this long, then belongs to the host. */
export const PREVIEW_OPENER_TIMEOUT_MS = 3_000;
/** One whose port its address names waits less: only its headers depend on who asks. */
const PREVIEW_AUTHOR_TIMEOUT_MS = 500;

/** "Back" to a page that left finds its port for this long. */
const LEFT_FOR_MS = 30 * 60_000;

/** One record: the pages by client id. The SW is stopped after 30 s without an event. */
const STORE = 'rifty-preview-frames';
const RECORD = '/rifty-preview-frames.json';

const PRUNE_ABOVE = 256;
/** Of the pages that left, the last ones. */
const KEEP_LEFT = 64;
/** `clients` lists no document before it commits: a younger entry is not a dead one. */
const COMMIT_GRACE_MS = 60_000;

const isBackable = ({ left, at }: KnownClient): boolean =>
  left !== undefined && Date.now() - at < LEFT_FOR_MS;
const isNameless = (client: Client): boolean => !client.url || /^(about|blob):/.test(client.url);

export class PreviewFrames {
  readonly #scope: ServiceWorkerGlobalScope;
  readonly #previewPrefix: string;
  readonly #known = new Map<string, KnownClient>();
  /** What the SW's previous run knew: `clients` lists no page whose leaving started this one. */
  #before = new Map<string, KnownClient>();
  /** The page asked under a token: a child's claim names the token, never a port. */
  readonly #asked = new Map<string, PreviewFrame>();
  #pruning = false;
  #saved = Promise.resolve();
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
    const { history } = this.#known.get(clientId) ?? {};
    this.#known.set(clientId, { kind, at: Date.now(), listens, history });
    if (this.#known.size > PRUNE_ABOVE) void this.#prune();
  }

  /** ADR-0160: such a client owns no bridge. A promise while the SW's previous run is read back. */
  isPreviewDocument(clientId: string, url?: string): boolean | Promise<boolean> {
    const kind = this.get(clientId);
    if ((kind !== undefined && kind !== 'host') || this.#portAt(url) !== undefined) return true;
    return this.restoring?.then(() => this.isPreviewDocument(clientId, url)) ?? false;
  }

  /** Keeps the known pages for the SW's next run; the event waits for it, its answer does not. */
  save(): Promise<void> {
    this.#saved = this.#saved.then(() => this.#save());
    return this.#saved;
  }

  async #save(): Promise<void> {
    await this.restoring;
    try {
      const store = await this.#scope.caches.open(STORE);
      const pages = [...this.#known].filter(([, { kind }]) => kind !== 'host');
      await store.put(RECORD, Response.json(pages));
    } catch (error) {
      console.warn('[rifty/service-worker] preview pages are not kept over a restart', error);
    }
  }

  async #restore(): Promise<void> {
    let pages = new Map<string, KnownClient>();
    try {
      const record = await (await this.#scope.caches.open(STORE)).match(RECORD);
      if (record) pages = new Map(await record.json());
    } catch (error) {
      console.warn('[rifty/service-worker] preview pages of the last run are not known', error);
    }
    this.#before = pages;
    for (const [id, page] of pages) if (isBackable(page)) this.#known.set(id, page);
    const clients = await this.#scope.clients.matchAll({ type: 'all', includeUncontrolled: true });
    for (const client of clients) {
      const page = pages.get(client.id);
      const frame = page?.kind ?? this.#frameOf(client);
      if (frame && frame !== 'host') {
        // One that asked meanwhile is known by its port alone.
        if (page && !this.#known.get(client.id)?.history) this.#known.set(client.id, page);
        else if (typeof this.get(client.id) !== 'object') this.set(client.id, frame);
      } else if (!isNameless(client)) this.set(client.id, 'host');
    }
  }

  /** The frame of a request whose client the SW has not seen, or null: the host's. */
  async identify({ clientId, request }: FetchEvent): Promise<PreviewFrame | null> {
    await this.restoring;
    const client = clientId === '' ? undefined : await this.#scope.clients.get(clientId);
    let frame = client === undefined ? null : this.#frameOf(client);
    const nameless = client && isNameless(client) ? client.url : null;
    const navigates = request.mode === 'navigate';
    if (frame === null && (nameless !== null || (client === undefined && navigates))) {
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
      // No live page's: "back" to one that left. A tab's is the host's, its user can type an address.
      // Chromium says which navigation goes back; Firefox does not.
      const returns = Reflect.get(request, 'isHistoryNavigation') !== false;
      if (client === undefined && returns && request.destination !== 'document')
        frame ??= this.#leftAt(request.url);
    }
    if (this.get(clientId) === undefined) this.set(clientId, frame ?? 'host');
    return frame;
  }

  /**
   * The program's page at the navigation's referrer, or null. The browser's word: no other site can say it.
   * The host can, from that address. A form of its own is let pass, it owns the origin; a link or a frame
   * is not: a frame loaded again is none of the program's. Two pages at it: `prefer`, a port.
   */
  async author({ method, referrer }: Request, prefer: number): Promise<PreviewFrame | null> {
    await this.restoring;
    let silent: PreviewFrame | null = null;
    const clients = await this.#scope.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });
    for (const client of clients) {
      if (client.url.split('#')[0] !== referrer) continue;
      const frame = this.#frameOf(client);
      if (!frame && method === 'GET') return null;
      // Its CSP blocks the script: it cannot say so itself.
      if (this.#known.get(client.id)?.listens === false && silent?.port !== prefer) silent = frame;
    }
    if (silent?.port === prefer) return silent;
    const question = { navigation: null, nameless: null, at: referrer };
    return (await this.#ask(question, PREVIEW_AUTHOR_TIMEOUT_MS, prefer)) ?? silent;
  }

  readonly onMessage = (event: ExtendableMessageEvent): void => {
    const data: Record<string, unknown> = event.data ?? {};
    const source = event.source as Client | null;
    if (!source?.id) return;
    const { type } = data;
    const entries = Array.isArray(data.entries) ? (data.entries as HistoryEntry[]) : [];
    if (type === PREVIEW_PAGE_LISTENS) {
      event.waitUntil(this.#arrives(source, entries));
    } else if (type === PREVIEW_PAGE_LEFT) {
      event.waitUntil(this.#leaves(source, entries));
    } else if (type === PREVIEW_CHILD_CLAIM && typeof data.token === 'string') {
      // The child itself sends it; a client with an address has no parent to be claimed by.
      const frame = this.#asked.get(data.token);
      if (frame && isNameless(source)) this.set(source.id, frame, false);
      event.ports[0]?.postMessage(null);
    }
  };

  #listens(client: Client): void {
    const frame = this.#frameOf(client);
    if (!frame || this.#known.get(client.id)?.listens) return;
    this.set(client.id, frame, true);
    void this.save();
  }

  /** From here on the page itself is asked: what left its frame before it is forgotten. */
  async #arrives(client: Client, entries: readonly HistoryEntry[]): Promise<void> {
    await this.restoring;
    const frame = this.#frameOf(client);
    const history = frame ? this.#withPorts(entries, frame) : [];
    const keys = new Set(entries.map(({ key }) => key));
    for (const [id, { left }] of this.#known)
      if (left?.some(({ key }) => keys.has(key))) this.#known.delete(id);
    if (frame) this.#known.set(client.id, { kind: frame, at: Date.now(), listens: true, history });
    await this.save();
  }

  async #leaves(client: Client, entries: readonly HistoryEntry[]): Promise<void> {
    await this.restoring;
    const kind = this.#frameOf(client) ?? this.#before.get(client.id)?.kind;
    if (!kind || kind === 'host') return;
    const left = this.#withPorts(entries, kind);
    // The last to leave is the last in the map.
    this.#known.delete(client.id);
    this.#known.set(client.id, { kind, at: Date.now(), listens: false, left });
    await this.save();
  }

  #leftAt(address: string): PreviewFrame | null {
    const bare = address.split('#')[0];
    for (const page of [...this.#known.values()].reverse()) {
      const entry = isBackable(page) && page.left?.filter(({ url }) => url === bare).pop();
      if (page.kind !== 'host' && entry)
        return { ...page.kind, port: entry.port ?? page.kind.port };
    }
    return null;
  }

  /** An entry the page did not make has the port the page before it in the frame told. */
  #withPorts(entries: readonly HistoryEntry[], { port }: PreviewFrame): HistoryEntry[] {
    const told = [...this.#known.values()].flatMap(({ history, left }) => left ?? history ?? []);
    const ports = new Map(told.map((entry) => [entry.key, entry.port]));
    return entries.map(({ url, key, own }) => ({
      url,
      key,
      port: own ? port : (ports.get(key) ?? port),
    }));
  }

  /** The frame its client shows after this navigation: "back" may lead to the page of another port. */
  async after({ clientId, request }: FetchEvent, frame: PreviewFrame): Promise<PreviewFrame> {
    if (Reflect.get(request, 'isHistoryNavigation') !== true) return frame;
    await this.restoring;
    const { listens, history } = this.#known.get(clientId) ?? {};
    if (!listens) return this.#leftAt(request.url) ?? frame;
    if (!history?.some(({ port }) => port !== frame.port)) return frame;
    const client = await this.#scope.clients.get(clientId);
    if (!client) return frame;
    const { port1, port2 } = new MessageChannel();
    const key = await new Promise((resolve) => {
      port1.onmessage = ({ data }) => resolve(data);
      setTimeout(resolve, PREVIEW_OPENER_TIMEOUT_MS);
      client.postMessage({ type: PREVIEW_RETURN_ASK }, [port2]);
    });
    port1.close();
    return { ...frame, port: history.find((entry) => entry.key === key)?.port ?? frame.port };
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

  /** The first page that says yes, at the port `prefer` if one does; null when none has by the deadline. */
  async #ask(
    question: PreviewOpenerQuestion,
    ms = PREVIEW_OPENER_TIMEOUT_MS,
    prefer?: number,
  ): Promise<PreviewFrame | null> {
    const waiting = new Set<string>();
    const pages: { client: Client; frame: PreviewFrame }[] = [];
    for (const client of await this.#scope.clients.matchAll({ type: 'window' })) {
      const frame = this.#frameOf(client);
      // Known and silent: no script yet, so it opened nothing, or none that answers.
      if (frame && this.#known.get(client.id)?.listens !== false) pages.push({ client, frame });
    }
    if (pages.length === 0) return null;
    const tokens: string[] = [];
    let other: PreviewFrame | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<PreviewFrame | null>((resolve) => {
        timer = setTimeout(() => {
          console.warn(
            `[rifty/service-worker] ${waiting.size} preview page(s) did not answer in ${ms} ms; ${
              question.at
                ? `a navigation from ${question.at} is not taken for a page's own`
                : `${question.navigation?.url ?? 'a request of an about: document'} goes to the host`
            }`,
          );
          // Not waited for again until it answers.
          for (const { client, frame } of pages)
            if (waiting.has(client.id)) this.set(client.id, frame, false);
          void this.save();
          resolve(other);
        }, ms);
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
            if (data === true) {
              if (frame.port === (prefer ?? frame.port)) resolve(frame);
              other ??= frame;
            }
            if (waiting.size === 0) resolve(other);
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
      const left = [...this.#known].filter(([, page]) => isBackable(page));
      for (const [id] of left.slice(-KEEP_LEFT)) live.add(id);
      const before = Date.now() - COMMIT_GRACE_MS;
      for (const [id, { at }] of this.#known)
        if (at < before && !live.has(id)) this.#known.delete(id);
    } finally {
      this.#pruning = false;
    }
  }
}
