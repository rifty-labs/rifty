# ADR 0747: A continuous workbench with a full-height preview

Status: Accepted
Date: 2026-12-29

## Context

The selected playground design (A) keeps source, output and the running page in view.
The previous 232 + 560 px columns left Monaco 180 px at 1024 and 76 px at 1280
with chat open. The terminal shortened the page even when only code needed more space.

## Decision

- Replace the floating cards of ADR-0124 with adjacent panes. Terminal and editor
  share a column. The page gets its own full-height column while serving.
- Keep Editor, Split and Preview together in the header. When the page is
  hidden, offer a separate tab beside the editor tabs. Pane headers stay the
  same height as files open and close. Filenames, Close and the server
  address share a baseline. Color the extension like its icon in the tree.
  Reserve space for Close. Below 470 px reveal inactive close buttons on
  hover or focus with a fine pointer. Keep them visible on touch screens.
  Offer a list when the tabs overflow.
- A cut in the lime diamond forms a prompt. Inter for controls and file
  tabs, JetBrains Mono for code and terminal.
  Cascadia Mono supplies single-cell symbols. All fonts are local.
  Supersedes ADR-0140 for chrome only.
- Bound splitters by available space. At 600–940 px move Files/Git into
  the header. From 720 px use one row, showing the port beside the
  preview link while the page is hidden. From 720 to 799 px an
  optional Split keeps the page beside code above a full-width terminal.
  Below 784 px, fit a 320 px page at 80–100% and show the scale beside
  its address. This leaves 463 px for code. Preview restores full scale.
  From 800 px the page gets its own column by default.
  Grow the editor to 600 px before widening
  the page past 320 px, then to 640 px before widening past 368 px.
  An explicit preview size overrides
  that preference within the splitter bounds. An open chat reserves 500 px for
  the editor before splitting with the page. Fold Files when four columns
  would leave under 560 px for code. At 1280 px give chat 268 px,
  code 600 px and the page 364 px. Reopening Files keeps both visible
  at 500 px and 320 px. In four columns grow code to
  600 px before widening the tree past 220 px. Keep Monaco, xterm and the preview
  frame mounted across view changes. Persist explicit sizes, never viewport clamps
  or a tree folded temporarily for Split. Agent edits to existing files reveal the
  page when folding the tree suffices and the user hasn't chosen a view.
  A newly created file leaves the tree available.
  CLI projects give their output more space until the user resizes the terminal.
- Keep the single project chooser of ADR-0165. Use searchable rows for starters
  and projects, retain setup costs, scratch actions, recovery and storage state.
  Escape dismisses either search. Before opening a project it clears the query.

## Consequences

The page stays tall through terminal resizes. Long terminal rows wrap earlier.
Focus and the temporary file drawer cost an action on a narrow screen. Returning
to a wider viewport restores the user's desktop sizes.
