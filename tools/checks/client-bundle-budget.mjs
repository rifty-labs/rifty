/**
 * CI-only packed JS ceilings; min bytes / sum of separately gzipped chunks.
 * 2026-12-09, Node24.16/esbuild0.28/Chromium148, PR #735 head @9532cedce (main @69a8785 + #735):
 * Rebaseline: generic gzip cap exhausted by cumulative runtime growth, no single leak. Generic
 * gzip per merged PR: 316309 (#643) … 317865 (#664) → 323883 (#721) → 323956 (#725) → 324436
 * (#730) → 326013 (#736) → 331878 (#728) → 333426 (#735) > 332000. Inbound, each alone vs main
 * @69a8785: #729 +4373/+8096, #732 +6268/?, #733 +5912/+6938, #726 +201/+5210 (generic/toolchain
 * gzip); all landed ≈350 KB generic, toolchain ≈400 KB + #732's (≈406 KB if it ≈ its generic
 * delta) vs the new 501000/569000.
 * User accepted this rebaseline 2026-12-09; size reduction is the user's, later (sandbox
 * capability atomicity) — no trimming or size mechanism now.
 * artifact    cleaned min/gzip    reintroduced io/compiler leak min/gzip
 * main        50543/17144       278888/90484
 * sw          17339/6094        125502/38769
 * generic     1084915/333426    4637393/1354725
 * toolchain   1219763/379215    4772082/1400345
 * Ceilings: cleaned ×1.5 rounded up to 1000 B; every remeasured leak crosses both.
 * 2026-12-17, main only: the page's eager graph lost the VFS backends (114301/35707 B at 1051f1db3 →
 * 50543/17144 B at 1ff23ebdc); the old ceiling would have let them back in.
 * Previous rebaseline 2026-09-13 @db50e46b2 (PR #299 follow-up); lazy default-vfs entry kept.
 * Bumps require remeasurement + cause here in the same PR. Absolute caps:
 * cumulative small growth can cross one; this is not a shrink-only ratchet.
 * 2026-12-18, toolchain only (ADR-0620): ready does not wait for what runs a program; the cap
 * covers the start set (what ready waits for). Cleaned 1219763/379215 → 479662/150508 B (PR
 * 6ff78b209 on main c8aa3033a); ×1.5 cap. The runner, asked for beside opening before ready,
 * 1176270/390061 B: start set + runner 1655932/540569 B keeps main's cap on all the owner loads
 * at boot, 1830000/569000. The leak (4772082/1400345) crosses both.
 * 2026-12-22, generic gzip only: 501000 → 511000, user accepted 2026-12-22. Cause: cumulative
 * growth since the 2026-12-09 rebaseline, no leak — merge-queue packed runs, generic gzip 333426
 * (#735) → 500579 (#998, main 86267d24c; 421 B left), largest steps #828 node:zlib +38572, #814
 * Node streams +31212, #848 web streams +25961, #923 readline +21343 (after #894 −15868), #845
 * +10490, #733 +9562, #778 +6698, #955 +5995, #732 +5789, #729 +4583; the rest ≤ 2.4 KB each.
 * Packed run (`--surface-only --check-budgets`): main 86267d24c 1563255/500579, #1005
 * @02e9ba148 (sha512 wasm core, pure-JS core removed) 1563686/500720 (+431/+141); main 00da53665
 * (#1002, #1001 in; merge queue) 1563459/500625 (375 B left), #1005 merged with it @26ee258bb
 * 1563910/500724 (+451/+99). Toolchain, boot caps unchanged.
 * 2026-12-23, sizes only (ADR-0640): `zlib.wasm` left the bundle for a file, about 35.9 KB gzip off
 * generic and 35.8 off toolchain. Packed run in CI @7da29f8af: generic 1454503/465227,
 * toolchain start set 214273/72135, start set + runner 1604521/527157. Caps unchanged, the manager's
 * decision: PRs in work take most of the room; they go down in a PR of their own after those.
 * 2026-12-25, toolchain start set + runner gzip only: 569000 → 576000 (the manager's decision). Cause:
 * #1065, Node's own http message classes; CI packed probe 51689867421 @c0a286a0a 570318, main 562910.
 * 2026-12-25, start set + runner gzip only: 569000 → 584000. Cause: PRs in work together, no leak —
 * main 562910, #1540 `module.registerHooks()` +5.6 KB (568499 at 07a98ce90, CI probe 51694448480),
 * #1065 +7.4 KB, #1090 +1.9 KB ≈ 577.8 KB, about 1 % left.
 * 2026-12-25, start set + runner gzip only: 584000 → 592000 (the manager's decision). Cause: PRs in work
 * together, no leak. CI packed runs: #1540 580581 (queue 51718740400); #1049, TypeScript 7 and WASI
 * `poll_oneoff`, +2445 (576689, probe 51718721737; main 574244, queue 51710864100); #1400 +1693 (576107,
 * probe 51719702900; main 574414, queue 51714434261); #1377 +426 (574433, probe 51711113880; main 574007,
 * queue 51706993423); #1475 +436 (564286, probe 51706616031; main 563850, queue 51701380092). Their sum,
 * not a run: 585581.
 * 2026-12-25, start set + runner gzip only: 592000 → 600000 (the manager's decision). Cause: PRs in work
 * together, no leak. CI packed runs: #1477, `sh` files run the language of a `sh -c` line, +2846 (589271,
 * queue 51755197607; main 586425, queue 51750578548); #1485, `receiveMessageOnPort` and Node's listeners of
 * a `MessagePort`, +3654 (590081, probe 51756523961; main 586427, queue 51745008075). Their sum, not a run:
 * 592925. #1485's part cannot come later: a program calls it synchronously, a chunk arrives by a promise.
 * 2026-12-25, start set + runner gzip only: 600000 → 603000 (the manager's decision). Cause: PRs in work
 * together, no leak. Packed runs: main with #1535 596632 (queue 51797359838); #1223, open files outlive a
 * rename or unlink, +2212 (583215, probe 51732244101; main 581003, queue 51725481564); #1029, guest `fetch`
 * and `http.request` to the project's servers, +3431 (599723, local run at 5829545229; main 596292, queue
 * 51791678980). Their sum, not a run: 602275. undici's fetch algorithm, 10 KB, is not in it: the first such
 * request loads it.
 * 2026-12-25, start set + runner gzip only: 603000 → 612000 (the manager's decision). Cause: #1533, Node's own
 * `inspect.js` in place of rifty's printer (ADR-0663), +8824: 610353 (local packed run at b3917f328d; main
 * 601529, queue 51825957782). It cannot come later: nearly every program prints, and `console.log` is
 * synchronous, so a file read at first use is a blocking request in each process and one more file to serve.
 * 2026-12-25, start set + runner: 1830000/612000 → 1835000/614000 (the manager's decision). Cause: two PRs in
 * work together, no leak. #1590, `node --import`, +2842/+1065; `process.cpuUsage()` (ADR-0681), +1846/+773
 * (1830819/612167; main 1828973/611394, local packed runs at 28dc90577c). With main's #1587 (1829458/611656)
 * their sum, not a run: 1834146/613494. The second cannot come later: the call is synchronous, and what it
 * returns is counted from the program's start.
 * 2026-12-26, start set + runner: 1835000/614000 → 1840000/616000 (the manager's decision). Cause: PRs in work
 * together, no leak. main 1831293/612398 (queue job 160372659082); #1492 +1268/+361, #1590 +2842/+1065,
 * #1471 about +909. The first three, not a run: 1835403/613824.
 * 2026-12-26, start set + runner: 1840000/616000 → 1843000/617500 (the manager's decision). Cause: three PRs in
 * work together, no leak. main 1836539/614697 (queue 51902546869); #1522, Node's global names in a program's
 * realm, +2973/+1501 (probe 51910552157: 1839512/616198); #1620, CallSites, +2147/+854; #1488 +1300/+500.
 * Sums, not a run: with the first two 1841659/617052; #1488 lands after a PR that takes 1658/396 off.
 * 2026-12-26, toolchain start set + runner gzip only: 617500 → 619000 (the manager's decision). Cause: #1632,
 * the npm image analysis lookup in the no-COI owner realm (ADR-0684): sha512Base64, the table read,
 * analysisTableLookup and its wiring, +936/+454 (1839093/617572; main at 52f14410 1838157/617118, local
 * packed runs on one merge, the PR's product files taken from main for the second).
 * 2026-12-27, start set + runner: 1843000/619000 → 1801000/608000 (the manager's decision). Cause: the walk of
 * `fs.cp` and the JS of zlib and Brotli left for files a program's first use reads (ADR-0640), −21756/−6103:
 * 1780503/599257 (local packed run at c2f3bbc24a; main 30554023ee 1802259/605360, queue 52110613460). Rule:
 * measured + 20000/8000, room for the PRs in work, rounded up to 1000.
 * 2027-01-01, start set + runner gzip only: 608000 → 616000, the coordinator's decision under the owner's
 * delegation of technical questions, 2027-01-01. Cause: PRs merged since 2026-12-27, no leak. Queue packed runs:
 * main with #1802 1784867/601167 (job 161327662981; the cap came from 599257, a local run 22 merges earlier, main
 * +2004 over them) → main 8d12a8fedf 1769224/607900 (job 164417084868; 100 B left), gzip +6733 over 250 steps.
 * Largest: #1965 +3198, #1839 +3186, #2018 +2297, #1872 +2029, #1890 +1319, #1940 +1306, #1938 +1301, #2027 +1273,
 * #1925 +1135; down: #1930 −6680, #1711 −5538, #2062 −4719, #1999 −3869, #1726 −3507, #1981 −2115; the other 235
 * together +16117, none ≥ 1000. 11 PRs whose queue run skipped packed (change scope) count in the next step. In
 * work, gzip by their managers, not measured here: #2251 +174, #2303 +112, #2289 +57, #2276 +17, #2293 +16 (sum
 * 376). CI probe at c165105f13 (run 53106619632, job 164451256266): 1769224/607900. Rule above: 607900 + 8000, up
 * to 1000. min stays: 1801000 ≥ 1769224 + 20000.
 * Raw reports/requests: docs/backlog/toolchain-build/reference/client-bundle-budget-evidence.json.
 */
export const CLIENT_BUNDLE_BUDGETS = {
  // 2026-12-29, gzip 26_000 → 27_000 (the manager's decision): #2085, a wait for the service worker's registration
  // that ends (ADR-0642's correction). It runs on the page before any Worker, so no later file can hold it.
  // Packed 26044 (run 52483246550, job 162365037767). min stays.
  main: { min: 76_000, gzip: 27_000 },
  // 2026-12-27, gzip 10_000 → 9_300 (the manager's decision): the Worker owner of a preview port is gone
  // (ADR-0123 note). Packed 21716/8433 (probe 52130044347). Room for the preview's HTTP `Origin`, cookies and
  // page script: about 600 gzip by estimate. min stays: ×1.5 of the recorded evidence is 26009.
  // 2027-01-02, gzip 9_300 → 10_000 (the coordinator's decision for C72, S2): a preview page's requests to a loopback
  // port of its project go to the project. Packed 24860/9460 at #2390's head, main a6dc13fb0c 23948/9156 (local packed
  // runs), +912/+304: the route and its check of the port +354/+111 (without the five below), each other one the head
  // of that day without it: the page's referrer on a site with TLS +185/+58, the address after a redirect +137/+57,
  // `Host` as the page wrote it +25/+14, a `blob:` Worker's requests +15/+2; then the review's: a port no project
  // names left to the browser and a lost connection told as one +196/+65. Rule: measured gzip + 500, rounded up to
  // 1000. min stays: 27000 is 2140 above the measure.
  sw: { min: 27_000, gzip: 10_000 },
  generic: { min: 1_628_000, gzip: 511_000 },
  toolchain: { min: 720_000, gzip: 226_000 },
};

/** Start set + what runs a program, both fetched at every boot (ADR-0620). */
export const CLIENT_BUNDLE_BOOT_BUDGETS = {
  toolchain: { min: 1_801_000, gzip: 616_000 },
};

/** The report must already include all readiness-joined JS requests. */
export function assertClientBundleBudgets(report, boot) {
  const failures = [];
  for (const [name, limits] of Object.entries(CLIENT_BUNDLE_BUDGETS)) {
    const matches = report.rows.filter((row) => row.name === name);
    if (matches.length !== 1) {
      failures.push(`${name}: expected one artifact, got ${matches.length}`);
      continue;
    }
    const row = matches[0];
    for (const [metric, ceiling] of Object.entries(limits)) {
      const bytes = row[metric];
      if (!Number.isSafeInteger(bytes) || bytes <= 0)
        failures.push(`${name}: invalid ${metric} byte count ${bytes}`);
      else if (bytes > ceiling) failures.push(`${name}: ${metric} ${bytes} B exceeds ${ceiling} B`);
    }
    if (!['generic', 'toolchain'].includes(name)) continue;
    // What runs a program (ADR-0620): fetched at every start beside opening, not awaited by ready.
    const runner = row.runner?.eager ?? [];
    const withRunner = CLIENT_BUNDLE_BOOT_BUDGETS[name];
    if (withRunner !== undefined && row.runner === undefined)
      failures.push(`${name}: missing runner`);
    else if (withRunner !== undefined) {
      for (const [metric, ceiling] of Object.entries(withRunner)) {
        const bytes = row[metric] + row.runner[metric];
        if (bytes > ceiling)
          failures.push(`${name}: start set + runner ${metric} ${bytes} B exceeds ${ceiling} B`);
      }
    }
    if (!Array.isArray(row.compiler) || row.compiler.length === 0)
      failures.push(`${name}: missing compiler provenance`);
    else if (row.compiler.some((path) => row.eager.includes(path)))
      failures.push(`${name}: TypeScript compiler in eager graph`);
    else if (row.compiler.some((path) => runner.includes(path)))
      failures.push(`${name}: TypeScript compiler in what runs a program`);
    const observations = boot.rows.filter((observation) => observation.name === name);
    if (observations.length === 0) failures.push(`${name}: missing browser boot observation`);
    const observedJs = new Set(
      observations.flatMap((observation) =>
        observation.requests.filter((path) => path.endsWith('.js')),
      ),
    );
    for (const path of observedJs) {
      if (!row.eager.includes(path) && !runner.includes(path))
        failures.push(`${name}: unaccounted boot JS ${path}`);
    }
  }
  if (failures.length) throw new Error(`Client bundle budget failed:\n${failures.join('\n')}`);
}
