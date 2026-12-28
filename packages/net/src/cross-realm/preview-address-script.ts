/**
 * What a preview page runs to see the address it would have on localhost (ADR-0690): takes
 * `<prefix><port>` off its own URL, then tells the Service Worker which navigations of browsing
 * contexts without a client are its own. Without the Navigation API the prefix stays, and routing by
 * the prefixed referrer with it.
 */

import {
  PREVIEW_ADDRESS_TIMING,
  PREVIEW_CHILD_CLAIM,
  PREVIEW_DOWNLOAD_MARK,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  buildPreviewPath,
} from '@riftydev/io/internal/primitives';

/** A server's head comes within five minutes (ADR-0688); a frame gone before it ends its download. */
const DOWNLOAD_HEAD_MS = 6 * 60_000;

/**
 * Self-contained, before any script of the page. The SW marks the documents that take the prefix off:
 * not a tab opened at the prefixed address, its user reloads and copies it. Terse: it goes
 * into every page.
 *
 * `mine` is evidence, not the referrer alone: host and program can both be at `/`. `seen`, what the
 * page did in the last ten seconds that may open a window: a click, its link's menu or a submit
 * unless the page cancelled it or stayed; `went`, its last navigation to another document; a frame
 * that names the address and is still blank, or left its blank window for it; `left`, any other blank
 * frame or window of its own that is leaving: only its `beforeunload` tells, without the address, so
 * it is asked last. `watch` covers `about:` children too, they have no script of their own; a frame's
 * `load` never reaches the window, so that one is on the document; it wraps the three calls no event
 * tells of (`open`, a click on a detached link, `form.submit`).
 * Only a child at the asker's address is asked to claim itself. A blank one must not be for another's
 * sake: Chromium gives `about:blank` no `controller` (so none asks), and a frame keeps its blank window for
 * the page that comes, which has none either if `navigator.serviceWorker` was read before.
 * Evidence is taken by `attempt`: what we cannot read (a form with a field named `getAttribute`) is no
 * evidence, and no error in the program. `object` and `embed` are not looked at: their requests go past
 * the Service Worker (Fetch standard).
 *
 * `download`: the browser shows the SW no request of a link with `download`, but `navigate` tells of
 * it. A hidden frame asks instead (`preview-download.ts` of the SW), in the host's page: the program
 * neither sees it nor forbids it by a CSP, and may leave: then the next download removes the frame, as
 * Chromium runs no timer a page that is gone has set, on the host's window neither. `navigateerror`
 * comes when every listener of the program has had its chance to cancel; ours is not the program's to
 * see. One that comes while they still run is of a navigation the program starts: that ends the download.
 *
 * A page that leaves its frame tells its history: "back" from another site finds no page to ask. One
 * whose frame is removed gets no `beforeunload`. A page that loads tells it too: its frame is back.
 */
export function previewAddressClientScript(port: number, previewPrefix?: string): string {
  const own = buildPreviewPath(port, previewPrefix).slice(0, -1);
  return `(() => {
const nav = window.navigation, sw = navigator.serviceWorker, { now } = Date, { setTimeout } = globalThis;
if (!nav || !sw) return;
const own = ${JSON.stringify(own)}, path = location.pathname;
if ((path + '/').startsWith(own + '/') && performance.getEntriesByType('navigation')[0]?.serverTiming.some((t) => t.name === '${PREVIEW_ADDRESS_TIMING}')) {
const state = nav.currentEntry?.getState();
history.replaceState(history.state, '', location.origin + (path.slice(own.length) || '/') + location.search + location.hash);
if (state !== undefined) nav.updateCurrentEntry({ state });
}
let went, download, seen = [], left = [];
const watched = new WeakSet();
const bare = (url) => String(url).split('#')[0];
const tell = (type) => sw.controller?.postMessage({ type, entries: nav.entries().map((e) => ({ url: bare(e.url), key: e.key })) });
const attempt = (read) => { try { return read(); } catch {} };
const resolve = (url, node) => attempt(() => bare(new URL(url, node.baseURI)));
const fresh = (it) => now() - it.at < 1e4 && !it.event?.defaultPrevented;
const add = (url, node, event, form) => { seen = seen.filter(fresh).concat({ url: resolve(url, node), event, form, at: now() }); };
const addForm = (form, event) => add(event?.submitter?.getAttribute('formaction') || form.getAttribute('action') || form.ownerDocument.URL, form, event, 1);
const isLink = (node) => node.matches?.('a[href],area[href]');
const isAbout = (win) => attempt(() => win.location.protocol === 'about:');
const isBlank = (win) => attempt(() => !win.closed && win.location.href === 'about:blank');
const children = (win) => Array.from(win).filter(isAbout).flatMap((child) => [child, ...children(child)]);
const leaves = (win) => win.addEventListener('beforeunload', () => { if (isBlank(win)) left.push(win); });
const save = ({ url, name }) => {
let host = window;
while (host !== host.parent && attempt(() => host.parent.document)) host = host.parent;
const old = () => { for (const frame of host.document.querySelectorAll('iframe[data-rifty-download]')) if (now() - frame.dataset.riftyDownload >= ${DOWNLOAD_HEAD_MS}) frame.remove(); };
const frame = host.document.createElement('iframe'), mark = '${PREVIEW_DOWNLOAD_MARK}';
const prefix = own.replace(/\\d+$/, '');
let path = url.slice(location.origin.length);
if (!path.startsWith(prefix) || !/^\\d+([/?]|$)/.test(path.slice(prefix.length))) path = own + path;
frame.style.display = 'none';
frame.referrerPolicy = 'no-referrer';
frame.dataset.riftyDownload = now();
frame.src = location.origin + (name ? own + '/' + encodeURIComponent(name.replace(/\\p{Surrogate}/gu, '\\ufffd')) + mark + path : path + mark);
old();
host.document.documentElement.append(frame);
setTimeout(old, ${DOWNLOAD_HEAD_MS});
};
const watch = (win) => {
const doc = win.document;
if (watched.has(doc)) return;
watched.add(doc);
const on = (type, listen, target = win) => target.addEventListener(type, (e) => attempt(() => listen(e)), true);
const click = (e) => { const link = e.composedPath().find(isLink); if (link) add(link.getAttribute('href'), link, e); };
on('click', click);
on('auxclick', click);
on('contextmenu', click);
on('submit', (e) => addForm(e.target, e));
on('load', (e) => { const child = e.target.contentWindow; if (child && isAbout(child)) { watch(child); leaves(child); } }, doc);
on('navigate', (e) => {
const url = bare(e.destination.url);
const name = e.downloadRequest, saves = typeof name === 'string';
if (saves || e.destination.sameDocument) seen = seen.filter((it) => it.url !== url);
else went = url;
if (!saves || !url.startsWith(location.origin + '/')) return;
e.preventDefault();
const file = download = { url, name, e };
Object.defineProperties(e, { defaultPrevented: { get: () => !!file.off }, preventDefault: { value: () => { file.off = 1; } } });
}, win.navigation);
on('navigateerror', (e) => {
const file = download;
went = download = 0;
if (!file || file.off || (file.e.eventPhase && (file.off = 1))) return;
e.stopImmediatePropagation();
save(file);
}, win.navigation);
const wrap = (owner, name, before) => {
const native = owner[name];
owner[name] = { [name](...args) {
attempt(() => before(this, args[0]));
const made = native.apply(this, args);
if (made) attempt(() => isBlank(made) && leaves(made));
return made;
} }[name];
};
wrap(win, 'open', (_, url) => { if (url) add(url, doc); });
wrap(win.HTMLElement.prototype, 'click', (node) => { if (!node.isConnected && isLink(node)) add(node.href, node); });
wrap(win.HTMLFormElement.prototype, 'submit', (form) => addForm(form));
};
const mine = ({ url, newWindow }) => {
url = bare(url);
if (url === went) { went = 0; return true; }
const did = seen.find((it) => fresh(it) && (it.url === url || it.form && it.url?.split('?')[0] === url.split('?')[0]));
if (did) { did.at = 0; return true; }
const names = (node) => { const to = node.getAttribute('src')?.trim(); return to && resolve(to, node) === url; };
const holds = (root) => [...root.querySelectorAll('*')].some((node) => {
if (!/^i?frame$/.test(node.localName)) return node.shadowRoot && holds(node.shadowRoot);
return names(node) && (!node.contentWindow || isBlank(node.contentWindow));
});
const take = (at) => at >= 0 && !!left.splice(at, 1);
left = left.filter(isBlank);
if (!newWindow && (take(left.findIndex((win) => attempt(() => names(win.frameElement)))) || attempt(() => [window, ...children(window)].some((win) => holds(win.document))))) return true;
return take(left.findIndex((win) => (win === win.parent) === newWindow));
};
watch(window);
if (window !== window.parent) {
let leaving;
addEventListener('beforeunload', () => { leaving = 1; });
addEventListener('pagehide', () => { if (leaving) tell('${PREVIEW_PAGE_LEFT}'); });
}
sw.addEventListener('message', (event) => {
const { type, token, nameless, navigation, at } = event.data ?? {};
if (type !== '${PREVIEW_OPENER_ASK}') return;
event.stopImmediatePropagation();
Promise.all(children(window).filter((child) => attempt(() => bare(child.location.href) === bare(nameless))).map((child) => new Promise((claimed) => {
const { port1, port2 } = new MessageChannel(), worker = child.navigator.serviceWorker.controller;
if (!worker) return claimed();
port1.onmessage = claimed;
worker.postMessage({ type: '${PREVIEW_CHILD_CLAIM}', token }, [port2]);
}))).then(() => event.ports[0].postMessage(!!attempt(() => at ? at === bare(location.href) : navigation ? mine(navigation) : bare(nameless) in window.__riftyBlobWorkers)));
});
sw.startMessages();
tell('${PREVIEW_PAGE_LISTENS}');
})();`;
}
