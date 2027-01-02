---
area: service-worker
status: draft
title: A new window or frame of the preview goes to the wrong page where the program's intent is not its navigation
created: 2026-12-27
why: a navigation without a client is put to the program's pages (ADR-0690), and they know what they meant to do, not what the browser did
user_story: As a developer whose app opens a payment window with "Please wait" in it, and whose first script sends it on, I want the window to load my `/pay`, but today it shows the host's page
sources: [ADR-0690, PR-1731-review, PR-1819-review]
code: [packages/net/src/cross-realm/preview-address-script.ts, packages/service-worker/src/preview-frames.ts]
---

## Context

Seen 2026-12-27, Chromium 148, a `node:http` program at 5173 in a preview frame.

1. The program's navigation goes to the host (it did not before ADR-0690), from a window or frame it made blank
   (`open('')`, an `iframe` without `src`; plain Chromium 108 and 148, a listener of the opener's on that window):

   | What sends it on | Requests | `beforeunload` heard |
   |---|---|---|
   | `location`, `open(url, name)`, `target`, `src`, a form, a timer of a script in it | one each | one each: the program's |
   | a script inside what is written, before the first `write` returns: `location`, `link.click()` | one | none: `write` took the listeners off |
   | the same script, a click on a link with `target="_blank"` | one | no click heard |
   | any, from a document without a `body`: `document.open()` alone, a `<script>` alone without `close()` | one | none, only `pagehide` |
   | `mailto:`, a file by `blob:` | none | one: evidence of nothing, item 2 |

   A `srcdoc` frame and one given `src='about:blank'` again have a `navigation.currentEntry`: `navigate` tells the
   address, and their `beforeunload` is no evidence.

   A script's `submit()` and `requestSubmit()` there are the program's. A form or a blank `iframe` in a
   shadow root is not: `submit` and `load` do not leave it.
   Also an `<iframe src="/inner">` in what is written into a window or frame (review of PR 1988; the same before it).
   Also a frame that a page whose CSP blocks inline scripts adds (`<iframe src="/inside">`), where that page is not its
   frame's first document: nobody answers for it (seen in the review of t3/preview-script-documents; the code is main's).
2. The host's navigation goes to the program, at exactly the same address:
   - a right click on a link, the menu closed, then within ten seconds the host opens that address;
   - a cancelled `click()` of a detached link, then the same;
   - an `iframe loading="lazy"` far below the screen, not loaded yet: as long as it waits;
   - a link just clicked, or its menu opened, or a form just sent: the address it had before its own handler
     changed it, and the one the program gives it later: ten seconds;
   - a router that `intercept()`s a navigation (Navigation API): its address, once.
   - a form just sent, GET or POST, whatever the query of the host's address: the browser writes a GET form's, so the
     path alone counts: ten seconds.
   - a `srcdoc` frame that has fetched something goes to an address: the Service Worker knows it and asks nobody, so the
     address is kept for the host's next frame there, once, until that frame goes on or is removed (review of PR 1988).
   - after a blank window of the program went to `mailto:` or to a file by `blob:`, or the user chose to stay in it (a
     `beforeunload` prompt looks the same either way), at any address: ten seconds, while the window is open.
   Two programs, two ports, each with a form to one path (`/search`) sent at the same moment: a page asked about the
   other's form uses its evidence up, so one window shows the host's page (run: 5 rounds of 6; a second apart, both are right).
   Two of one page are told apart (run: four rounds, COI and no-COI).
3. "Back" from another site (review of PR 1731; run in Chromium 148 and Firefox 150 but for JSON and the same address):
   - to a page whose CSP blocks inline scripts, or a JSON page, that was not its frame's first
     document: the host's, such a page tells no history;
   - two programs left the same address: the one that left last;
   - Firefox: a frame that went from port 5173 to port 3000: 3000 gets 5173's address;
   - two pages back at once to a page sent with `Referrer-Policy: no-referrer`: the host's, it was the
     program's before ADR-0690; the reviewer's guess is that `navigation.entries()` gives no `url` for it;
   - a page asked about a navigation that leaves without an answer: the 3 s timer writes its entry
     again without the history (`#ask`; run against fake clients). Fix: spare an entry that has `left`.
   Firefox: a new frame of the host at the address of a page that left (to another site or a JSON page,
   or removed after a download) is the program's, half an hour.
4. A blank window that leaves tells no address, so it stands for the first navigation asked about (review of PR 1819):
   - `src='/file'` on one blank frame and another blank one sent to `/file` too: the host's next frame goes to the
     program (not before PR 1819: there the frame with the `src` used the evidence up). With a page instead of a file, only until it loads;
   - a frame of the host, or of a second program, at the moment a blank frame of the program leaves;
   - a `target` the page's handler gives and takes back at once, or a window renamed right after the click: the address
     is answered, the leaving is not matched to it, and the host's next one goes to the program: ten seconds at most;
   - a page of the program and a page nested in it, each sending a blank frame at once.
5. By reading: a forged `entries: [null]` rejects in the SW's message handler; `#arrives` saves twice.
6. C18, from the audit of 2026-12-29, graded read (the reviewers of #1819, #1875, #1910 ran Chromium 148 with the real
   page script and `PreviewFrames` in a service worker; the grader did not). Silent, the wrong page shows:
   - `<a target="_blank">` with no `href`, its click handler sets one (`onclick="this.href='/late'"`): the new window
     is the host's page (`GET /late` with an empty client id, `identify` → host);
   - a link or form with `target="_blank"` whose handler changes `href`/`action`, the caller putting the old value back
     right after `click()`/`requestSubmit()`: the window is the host's, a POST goes to the host;
   - a blank frame of the program sent to an address answered 204 while another blank frame holds the same `src`: for
     10 s the host's own next frame there gets the program's page;
   - a cancelled click on a link with `download` or a `target` to an absolute `http://localhost:<port>`, then
     `location.assign` of that address: a download or a new window instead of the navigation;
   - the host embedded at `localhost:<port>` where a second server of the project listens, a form with an absolute
     `action` to that port: the POST reaches the wrong server of the project.
   By reading (`preview-address-script.ts`): a link counts only with an `href` at capture; the address is read at the
   event, on a timer and when asked, not in between; an unused `left` entry answers any frame address for 10 s.

Declared in `docs/public/compat/http.md`, "Address of a page in the preview".
