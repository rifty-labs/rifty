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
  PREVIEW_LOCALHOST_MARK,
  PREVIEW_OPENER_ASK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  PREVIEW_RETURN_ASK,
  buildPreviewPath,
} from '@riftydev/io/internal/primitives';

/** A server's head comes within five minutes (ADR-0688); a frame gone before it ends its download. */
const DOWNLOAD_HEAD_MS = 6 * 60_000;

/**
 * Self-contained, before any script of the page. The SW marks the documents that take the prefix off:
 * not a tab opened at the prefixed address, its user reloads and copies it. Terse: it goes
 * into every page.
 *
 * `mine` is evidence, not the referrer alone: host and program can both be at `/`. `seen`, what the page did in the
 * last ten seconds that may open a window: a click, its link's menu or a submit unless the page cancelled it or
 * stayed. Its address is the one before the page's handlers, after them or now: they may change it, and a pager's
 * link names the next page soon after. `went`, its last navigation to another document; a frame that names the
 * address and is still blank, or left its blank window for it; `left`, any other blank frame or window of its own
 * that is leaving: only its `beforeunload` tells, without the address, so it is asked last. `watch` covers `about:`
 * children and blank windows too, they have no script of their own; a frame's `load` never reaches the window, so
 * that one is on the document; it wraps the three calls no event tells of (`open`, a click on a detached link,
 * `form.submit`), and those that take every listener off the document (`document.write`). The first page of a blank
 * window gets the same `Window`: what `watch` put there ends with its document. Strict: a bare `open()` of that
 * window has no `this`, and must not get ours. Only a child at the asker's address is asked to claim itself. A blank
 * one must not be for another's sake: Chromium gives `about:blank` no `controller` (so none asks), and a frame keeps
 * its blank window for the page that comes, which has none either if `navigator.serviceWorker` was read before.
 * Evidence is taken by `attempt`: what we cannot read (a form with a field named `ownerDocument`) is no evidence, and
 * no error in the program. The clock is taken before the program may put a fake one in its place. `object` and
 * `embed` are not looked at: their requests go past the Service Worker (Fetch standard).
 *
 * `download`: the browser shows the SW no request of a link with `download`, but `navigate` tells of
 * it. A hidden frame asks instead (`preview-download.ts` of the SW), in the host's page: the program
 * neither sees it nor forbids it by a CSP, and may leave: then the next download removes the frame, as
 * Chromium runs no timer a page that is gone has set, on the host's window neither. `navigateerror`
 * comes when every listener of the program has had its chance to cancel; ours is not the program's to
 * see. One that comes while they still run is of a navigation the program starts: that ends the download.
 *
 * `go`, the same way: a navigation to `http://localhost:<port>` is one to the preview of that port. Its own
 * port is this page's origin; of another one the SW tells (`preview-redirect.ts`). A form's data comes with
 * `navigate`, with what `formdata` changed; its encoding does not. A form's fields hide its methods: ours gets them all
 * in one call. A window opened there, `target="_top"`
 * and the first address of a frame are no navigations of this page. The program hears one `navigate` of the
 * two: to its own port the second, of its own origin, which its router may take over; to another the first.
 *
 * Two ports of a project share the frame's history, and no address says which entry is whose: a page names
 * its own ones as it starts and leaves, and where it goes when it goes back (`returns`).
 *
 * A page that leaves its frame tells its history: "back" from another site finds no page to ask. One
 * whose frame is removed gets no `beforeunload`. A page that loads tells it too: its frame is back.
 */
export function previewAddressClientScript(port: number, previewPrefix?: string): string {
  const own = buildPreviewPath(port, previewPrefix).slice(0, -1);
  return `(() => {
'use strict';
const nav = window.navigation, sw = navigator.serviceWorker;
if (!nav || !sw) return;
const own = ${JSON.stringify(own)}, path = location.pathname;
if ((path + '/').startsWith(own + '/') && performance.getEntriesByType('navigation')[0]?.serverTiming.some((t) => t.name === '${PREVIEW_ADDRESS_TIMING}')) {
const state = nav.currentEntry?.getState();
history.replaceState(history.state, '', location.origin + (path.slice(own.length) || '/') + location.search + location.hash);
if (state !== undefined) nav.updateCurrentEntry({ state });
}
const now = Date.now, later = setTimeout;
let went, returns, stopped, coding = [], seen = [], left = [];
const watched = new WeakSet();
const bare = (url) => String(url).split('#')[0];
const tell = (type) => sw.controller?.postMessage({ type, entries: nav.entries().map((e) => ({ url: bare(e.url), key: e.key, own: e.sameDocument })) });
const attempt = (read) => { try { return read(); } catch {} };
const resolve = (url, node) => attempt(() => bare(new URL(url, node.baseURI)));
const fresh = (it) => now() - it.at < 1e4 && !it.event?.defaultPrevented;
const known = (it) => [it.first, it.then, it.read()];
const add = (to, doc, event, form) => {
const read = () => attempt(to);
const it = { read, win: doc.defaultView, event, form, first: read(), at: now() };
later(() => { it.then = read(); });
seen = seen.filter(fresh).concat(it);
};
const addLink = (link, event) => add(() => resolve(link.getAttribute('href'), link), link.ownerDocument, event);
const attribute = (node, name) => Element.prototype.getAttribute.call(node, name);
const addForm = (form, event) => {
coding = [['enctype', event?.submitter?.getAttribute('formenctype') ?? attribute(form, 'enctype')], ['accept-charset', attribute(form, 'accept-charset')]];
add(() => resolve(event?.submitter?.getAttribute('formaction') || attribute(form, 'action') || form.ownerDocument.URL, form), form.ownerDocument, event, 1);
};
const isLink = (node) => node.matches?.('a[href],area[href]');
const isAbout = (win) => attempt(() => win.location.protocol === 'about:');
const isBlank = (win) => attempt(() => !win.closed && win.location.href === 'about:blank');
const children = (win) => Array.from(win).filter(isAbout).flatMap((child) => [child, ...children(child)]);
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
later(old, ${DOWNLOAD_HEAD_MS});
};
const marked = location.origin + own + '/${PREVIEW_LOCALHOST_MARK}';
const submitForm = HTMLFormElement.prototype.submit;
const go = (win, url, { navigationType, formData }) => {
if (!formData) return win.location[navigationType === 'replace' ? 'replace' : 'assign'](url);
const doc = win.document, root = doc.documentElement, form = doc.createElement('form');
form.method = 'post';
form.action = url;
for (const [name, value] of coding) if (value !== null) form.setAttribute(name, value);
form.append(...Array.from(formData, ([name, value]) => {
const input = doc.createElement('input'), file = typeof value !== 'string';
input.type = file ? 'file' : 'hidden';
input.name = name;
if (!file) input.value = value;
else if (value.name || value.size) { const files = new DataTransfer(); files.items.add(value); input.files = files.files; }
return input;
}));
root.append(form);
submitForm.call(form);
root.removeChild(form);
};
const watch = (win) => {
const doc = win.document;
if (watched.has(doc)) return;
watched.add(doc);
const here = (act) => { if (doc.defaultView) attempt(act); };
const all = [];
const on = (type, listen, target = win) => { all.push([target, type, (e) => here(() => listen(e))]); };
const listenAll = () => { for (const [target, type, hear] of all) target.addEventListener(type, hear, true); };
const click = (e) => { const link = e.composedPath().find(isLink); if (link) addLink(link, e); };
on('click', click);
on('auxclick', click);
on('contextmenu', click);
on('submit', (e) => addForm(e.target, e));
on('load', (e) => { const child = e.target.contentWindow; if (child && isAbout(child)) watch(child); }, doc);
if (win !== window) on('beforeunload', () => { if (isBlank(win)) left.push(win); });
on('navigate', (e) => {
const { downloadRequest: name, destination } = e, saves = typeof name === 'string', to = new URL(destination.url);
const local = to.origin !== location.origin && to.protocol === 'http:' && /^(localhost|127(\\.\\d+){3}|0\\.0\\.0\\.0|\\[::1])$/.test(to.hostname);
if (local && +(to.port || 80) === ${port}) to.href = location.origin + to.pathname + to.search + to.hash;
const url = bare(to), here = url.startsWith(location.origin + '/');
if (saves || destination.sameDocument) seen = seen.filter((it) => !known(it).includes(url));
else went = url;
if (win === window) returns = destination.key;
if (url.startsWith(marked)) return e.stopImmediatePropagation();
if (!e.cancelable || !(local || (saves && here))) return;
e.preventDefault();
if (here && !saves) e.stopImmediatePropagation();
const it = stopped = { e, act: () => saves && here ? save({ url, name }) : go(win, here ? to.href : marked + encodeURIComponent(to), e) };
Object.defineProperties(e, { defaultPrevented: { get: () => !!it.off }, preventDefault: { value: () => { it.off = 1; } } });
}, win.navigation);
on('navigateerror', (e) => {
const it = stopped;
went = stopped = 0;
if (!it || it.off || (it.e.eventPhase && (it.off = 1))) return;
e.stopImmediatePropagation();
it.act();
}, win.navigation);
listenAll();
const wrap = (owner, name, before, after) => {
const native = owner[name];
attempt(() => { owner[name] = { [name](...args) {
here(() => before?.(this, args[0]));
const made = native.apply(this, args);
here(() => after?.(made));
return made;
} }[name]; });
};
wrap(win, 'open', (_, url) => { if (url) { const to = resolve(url, doc); add(() => to, doc); } }, (made) => { if (isBlank(made)) watch(made); });
wrap(win.HTMLElement.prototype, 'click', (node) => { if (!node.isConnected && isLink(node)) addLink(node); });
wrap(win.HTMLFormElement.prototype, 'submit', (form) => addForm(form));
for (const name of ['open', 'write', 'writeln']) wrap(win.Document.prototype, name, null, listenAll);
};
const mine = ({ url, newWindow }) => {
url = bare(url);
if (url === went) { went = 0; return true; }
const take = (at) => at >= 0 && !!left.splice(at, 1);
const did = seen.find((it) => fresh(it) && known(it).some((to) => to === url || it.form && to?.split('?')[0] === url.split('?')[0]));
if (did) { did.at = 0; take(left.indexOf(did.win)); return true; }
const names = (node) => { const to = node.getAttribute('src')?.trim(); return to && resolve(to, node) === url; };
const holds = (root) => [...root.querySelectorAll('*')].some((node) => {
if (!/^i?frame$/.test(node.localName)) return node.shadowRoot && holds(node.shadowRoot);
return names(node) && (!node.contentWindow || isBlank(node.contentWindow));
});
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
if (type === '${PREVIEW_RETURN_ASK}') { event.stopImmediatePropagation(); event.ports[0].postMessage(returns); }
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
