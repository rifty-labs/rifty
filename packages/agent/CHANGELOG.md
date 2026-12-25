# Changelog

## [Unreleased]

- The default prompt says that functions, `source`, `eval` and `set -x` run, and which shell syntax is still refused.
- The default prompt says that loops, `[ … ]`, `export`, `read` and `set -e` run, and which shell syntax is still refused.
- The default prompt says that `case`, `${X:-y}` and `$((…))` run, and which shell syntax is still refused.
- The default prompt says which shell syntax runs (redirects, heredocs, `$(…)`, `if`, groups) and which is refused.
- Describe process restoration and shared state in no-COI command guidance.
- Symbolic links (ADR-0596): `AgentFiles.list` entries gain kind `link` (+ `target` when the host reads it); `list_files` shows `link -> target` (`link@` without one) and never descends a link (`find`); `glob` matches link names without descending (Node `fs.globSync`); `grep` skips links met in the walk and follows a named one (GNU `grep -r`). Resource discovery classes a link by what it names, a broken one skipped (Pi `statSync`). The Workbench host refuses an edit addressed to a link: `NotImplementedError('agent.workbench.change-through-link')`.
- `patch-differential.test.ts`: both rows over the 40 000 generated inputs yield a macrotask turn every 500 inputs, so their bound fires (15 s / 10 s from EPYC 7763; the 40 000-input row ran 6.9 s green past its 5 s before). The bound guards the loop's total, not one hanging sync call.
- Manifest `repository`, `homepage` and `bugs` name `rifty-labs/rifty` (the repository moved there on 2026-12-06); npm provenance compares `repository` with the publishing repository.
- `apply_patch` / `applyPatch` / `parseUnifiedPatch` no longer lose or misapply a hunk, nor drop a miscounted edit, with `ok` (ADR-0582 §3); such a patch is rejected whole, before any write (`patch-malformed`): an `@@` line that is no valid hunk header, or has no `---`/`+++` before it, or has anything between it and the previous hunk of its file — main dropped that hunk (a blank or prose line, a dropped or mangled header between files); a `-`/`+` line (a bare `-- ` included) in a hunk's tail, the lines after its counted body that read as body (space, `-`, `+`, `\`, empty) — main skipped it (a miscounted body, also behind blank and context lines; a bullet or a `---` rule after the hunk); an edit-like line in a git header zone that ends at a `---`/`+++` pair, and a git header line anywhere in the zone contradicting that pair (`deleted file mode` or `new file mode` over an edit, `rename from/to` naming other paths) — main ignored them. A git header zone (from `diff --git` to the next pair, git diff header — `diff --git`, `--cc`, `--combined` — `@@` line or end) with no pair — pure rename, empty file, mode change, real `git format-patch` and `git log -p` output included — and any `copy from`/`copy to` anywhere in a git header zone throw `NotImplementedError('agent.apply_patch.rename' | '…empty-file' | '…mode' | '…copy')`; alone such a diff was "no file diffs found", beside another diff it was lost. Unchanged (main's result): a tail of context, markers and empty lines, prose, blank lines and a signature in a git header zone that has its pair, and text after a line that ends a hunk's tail — notes after a fence, a `git log -p` message, the next mail of a series, a `git format-patch` signature (`-- ` or `--`, then git's version line), non-git `diff -…` lines; an edit there is still prose (known limitation). A copy line outside a git header also matches the `---`/`+++` path as written (`git diff --no-prefix` under a directory `a/`).
- `@riftydev/agent/project-tools` (ADR-0582): `applyPatch`, `parseUnifiedPatch`, `planUnifiedPatch`, `glob`, `grep`, `list`, `decodeText` as plain functions over `AgentFiles` for hosts with their own agent loop; structured results with a truthful `capped`; `ProjectToolError` (`code`, `path`, `hunk`, `cause`); `applyPatch` reports `written: 'no' | 'unknown'` for the file a write stopped at — `'no'` only when rifty refused it, the host's error kept as is (#521). The entry's import graph has no Pi and no session; installing `@riftydev/agent` still installs Pi, `@riftydev/workbench` and `@riftydev/sdk`.
- `apply_patch` / `applyPatch` keep main's engine — same reading, placement, results and rejection texts — with four gates against data loss (ADR-0582 §3): a copy whose `copy from`/`copy to` line names the rename-shaped file diff right after it, with or without `diff --git`, throws `NotImplementedError('agent.apply_patch.copy')` (deleted the source), a rename onto an existing file rejects (overwrote it), a file in two diffs, however spelled, rejects with nothing written (partial write), and one file spelled two ways on `---`/`+++` is one edit (was renamed onto itself and deleted). Checked by an in-tree differential against main's engine over 40 seeds. Known limitations of the engine (dropped later hunks after blank/prose lines, miscounted headers or invalid `@@` lines; skipped git header lines; out-of-order hunks; newline markers; CRLF mixes) are listed in ADR-0582 and the README; their fix is a separate change.
- `glob` (and the `glob` tool) use Node's `path.matchesGlob` dialect: braces, character classes, extglob; dot names still match; `{a,b}`/`[ab]` matched nothing before. Glob syntax is no longer literal: `app/[slug]/page.tsx` must be written `app/[[]slug[]]/page.tsx`, a lone `{` as `[{]`, and a name with braces around a comma (`{a,b}.ts`) can only be matched with `?` in their place; `a**b` stays in one segment; `\` is a separator. The `glob` tool description says so. Walk/match caps no longer report `capped` at exactly 2000 entries / 500 matches.
- Breaking for custom `AgentFiles` hosts: `read` must reject a non-text file with `NonTextFileError` (or decode with `decodeText`); a bare `TypeError` or `'Binary file'` error now fails `grep` instead of skipping the file. `change` must call its transform again only if the last result was not written.
- Pi core/ai 0.85.1 → 1.6.0. Compaction, `convertToLlm` and the skills formatter are ported from pi CLI 1.6.0 (`src/pi-cli/`, MIT notice in `THIRD_PARTY_NOTICES.md`) and differential-tested against the real CLI (ADR-0569). Follows CLI 1.6.0: summary requests carry no `maxTokens`, new turn-prefix prompt, thinking left out of summaries, projected estimates count the system prompt, a length stop below the model limit gets one compact-and-continue, failed recovery emits the CLI's `compaction` end event. Abort-skipped tool calls get Pi's own "Operation aborted" result (receipt `cancelled/applied:no`); the synthetic completion is removed. Prompt changes enter history as `system` messages (`sections.prompt`); transcripts and `initialMessages` admit them; the archive keeps conversation only. `project_context` uses CLI 1.x bytes; prompt profile id `pi-1.6.0+rifty-adapter-v2`. `Type` stays public via a direct `typebox` 1.3.27 dependency (ADR-0570); tool `parameters` accept any JSON Schema, validation messages are pi-schema's; tool parameters with `Type.Refine` refinements or `Format.Set` custom formats now throw `NotImplementedError` (pi 1.x validates JSON Schema only and would skip them silently); `Type.Void` arguments are now rejected by pi. `CompactionSummaryMessage` type exported. Breaking: custom `streamFn`/providers receive pi 1.x `TranscriptContext` (prompt and tools as system messages, no `systemPrompt`/`tools` fields); `exportTrace().transcript` and `message_end` events carry `system` prompt-state messages wherever the prompt or tools changed (first in a fresh session; after a restored history they follow it), `toolsAdded` holding full tool schemas; the OpenAI-compatible wire sends the prompt as `system`, not `developer`, except to api.openai.com; tool declarations omit `strict: false` (wire probe `pi-0.85.1-typebox-tool-probe.json`); TypeBox refinements and custom formats throw.

- The no-COI commands-mode host note no longer claims a fresh environment: fresh cwd/env in one shared JS realm, with the measured persisting state (compat process.md "Shared realm across no-COI `node` invocations").

- Prompt host facts state the real shell subset (heredoc/compound/`$(…)`/process substitution/fd redirects fail loudly, other bash features may differ, no python or native binaries) instead of claiming every unsupported shell feature fails loudly; no-COI notes add that background `&` is rejected.

- Keep transcript notice types aligned with emitted notice events when archive receipts are enabled.

- Describe connected/unconnected SDK registry accurately in prompt notes; remove the host-only dependency instruction. Ordinary shell npm install uses SDK admission and policy (ADR-0487).

- Export a pure native-event transcript reducer with stable rows, streaming/final messages, cancelled tools, output and continuation notices; budget terminals preserve prior history (ADR-0485).

- Sandbox agent hosts accept distinct files/shell policies over one root, enforced by SDK project handles; reference README defaults unrestricted (ADR-0484).

- Built-in OpenAI catalog entries support `textOnlyContent`; native transport sends strings and refuses image prompts/history before network (ADR-0483).

- Shell results preserve streamed stdout/stderr order after the status header.
- Optional shared OPFS conversation archive: original messages survive reset/compaction/reload; read-only cross-project search and pagination, durable receipts and visible storage errors; host-restored `initialMessages` are counted (`restoredMessageCount`), not re-archived; `archive_search` lists newest first, skips image bytes and reports bounded `corrupt` entries (`corruptCount` total) without hiding healthy conversations; files written before `restoredMessageCount` read as 0 restored (ADR-0482).

- Repeated-call detection ignores mutation host-diagnostics timing (pending vs settled); README/ADR-0475 note state exactly which consumer results get budget receipts.
- Breaking: scrub built-in keys and declared `secrets` once at provider ingress in provider error text only (`errorMessage`, retry/compaction errors, thrown request errors; assistant text/thinking stay raw); headers are no longer implicit secrets; export-time redaction removed (ADR-0479).

- Clarify native assistant retries versus the prohibition on tool-action replay.

- Default600s and model-facing budget receipts; exact-edit hints, third-repeat native steering, bounded post-mutation diagnostics and shared recipe v2 with opt-out.

- Native Pi retry/compaction, bounded context recovery, restorable summary details and full current-session attempt usage.

- Keep native trace statuses and event/message tags valid when a catalog header matches a protocol word; mask credentials in payload values/keys, preserving ordinary tool metadata.

- Accept native image prompts, including image-only input; reject text-only/binary mismatches before dispatch.

- Breaking: native pi Models catalog replaces settings/streamFn session forms; per-model defaults, active setModel and effective redacted trace.

- Restore native `initialMessages` in fresh sessions; validate required native fields and tool pairs, expose trace provenance and count only new-run usage (ADR-0466).

- Refuse pi-expandable commands inside `send` after resource discovery and budget/cancellation checks; first and later sends report the same error without model dispatch (ADR-0442).
- Load pi 0.85.1 project context/skills by default; resource reports, opt-outs and explicit reload. Preserve profile paragraphs; adopt custom-prompt tail (ADR-0440 supersedes ADR-0434 tail clause).
- `reload()` retries a failed startup read; `list` entries outside the listed directory are reported; unreadable ignore files skip silently as the CLI.
- Resource report lists `.pi/prompts` templates discovered as the CLI does (ignore rules, no dotfiles, non-recursive) as unsupported, never loaded, so hosts refuse exactly what pi would expand.

- Make the package public; add settings-free native StreamFn transport and
  truthful custom trace provenance (ADR-0436).
- Put shell status/exit/error/worker/effects and preview HTTP status in bounded
  model-facing result text; keep structured details.
- Keep generic network errors product-neutral; Playground owns its proxy help.

- Expose the shared coding policy for native consumers; retain the complete default browser prompt bytes.


- Declare a shared coding-profile metadata surface for external consumers (ADR-0434; RED scaffold).

- no-COI host over public sandbox.project: project policy, caller-owned mode
  changes and native Stop/Worker uncertainty; preserve SDK failure code/path. ADR-0426.
- Headless Pi 0.85.1 agent over public Workbench hosts; exact file tools, shell,
  optional diagnostics/preview, native consumer tools/instructions/fetch/streamFn.
- Retained history after provider failure, settled Stop outcomes, per-run limits,
  16 KiB text results and key-free session traces. ADR-0424.
