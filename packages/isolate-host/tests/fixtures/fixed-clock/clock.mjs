// One fixed `Date.now()` for the thread that imports it — the times a template decode stamps on the
// directories it makes itself — so two decodes compare byte for byte (AGENTS.md §Fidelity:
// OS-reading seam; `template-decode-thread.test.ts`).
Date.now = () => 1_700_000_000_000;
