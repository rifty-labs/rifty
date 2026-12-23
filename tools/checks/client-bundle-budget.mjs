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
 * 2026-12-23, down (ADR-0640): `zlib.wasm` left the bundle for a file. Packed run, this change over
 * main f9aae8cad: generic 1430382/457492 (was 1563459/500625 at main 00da53665, before #1015, #1026
 * and #1052), toolchain start set + runner 1580037/518949; over main 07a9ef608 (#1024 in, about +5.2 KB
 * gzip): 1448300/462668 and 1597969/524529; the start set alone 213673/71847. The ×1.5 rule stops for
 * these three: it would let the 35 KB be spent unseen. Caps, the manager's decision 2026-12-23:
 * generic 1518000/485000 and start set + runner 1676000/550000 leave room for PRs in work (#1042
 * about +12 KB gzip, #1065 about +14 KB); the start set 257000/87000, its size plus 20 %.
 * Raw reports/requests: docs/backlog/toolchain-build/reference/client-bundle-budget-evidence.json.
 */
export const CLIENT_BUNDLE_BUDGETS = {
  main: { min: 76_000, gzip: 26_000 },
  sw: { min: 27_000, gzip: 10_000 },
  generic: { min: 1_518_000, gzip: 485_000 },
  toolchain: { min: 257_000, gzip: 87_000 },
};

/** Start set + what runs a program, both fetched at every boot (ADR-0620). */
export const CLIENT_BUNDLE_BOOT_BUDGETS = {
  toolchain: { min: 1_676_000, gzip: 550_000 },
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
