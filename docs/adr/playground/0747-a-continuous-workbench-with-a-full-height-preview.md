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
- Keep Editor, Split and Preview together. When the page is hidden, show
  the port and new tab action beside the editor tabs. Below 600 px put
  them beside the project status to leave room for filenames.
  Keep pane headers aligned as files open and close. Color the extension
  like its icon in the tree. Keep Close visible on all tabs. Offer a list
  when the tabs overflow.
- A cut in the lime diamond forms a prompt. Inter for controls and file tabs,
  JetBrains Mono for the active project name, code and terminal.
  Cascadia Mono supplies single-cell symbols. All fonts are local.
  Reserve the lime top edge for the current document. A neutral underline
  marks the selected panel tab and an outline marks each active view.
  Supersedes ADR-0140 for chrome only.
- Bound splitters by available space. At 600–940 px keep one project
  header with search. Put Files, Git, Terminal and the view switcher in
  the status bar to leave two rows above the code.
  At 720–799 px Split is optional. Keep 479 px for code and 57 terminal columns.
  The page renders at the remaining 240–319 px, so its media queries
  match the pane. Resizing the terminal never shortens the page.
  From 800 px the page gets its own column by default. Without chat,
  grow the editor to 600 px before widening the page past 320 px, then
  to 640 px before widening past 368 px. Explicit sizes take precedence
  within the splitter bounds.
- With chat open, reserve 500 px for code before splitting. Fold Files
  automatically until 580 px of code and a 360 px page fit alongside it.
  At 1280 px the 50 px rail leaves 600 px for code. It can narrow to
  46 px to preserve Split. Manually opening Files leaves
  500 px of code and a 320 px page. At 1440 px all four panes fit with
  the page still 360 px wide. Keep Monaco, xterm and the preview
  frame mounted across view changes. Persist explicit sizes, never viewport clamps
  or a tree folded temporarily for Split. Agent edits to existing files reveal the
  page when folding the tree suffices and the user hasn't chosen a view.
  A newly created file leaves the tree available.
  Below 740 px chat covers the work area. Switching to code, terminal or
  preview keeps the conversation and draft mounted. Closing ends the session.
  CLI projects give their output more space until the user resizes the terminal.
  Keep Save beside the scratch name before and after editing. Group
  status and Run or Stop with the project. Center search between the
  project and the actions on the right. Without view controls, search grows.
- Stop keeps the primary terminal. Closing a busy tab hangs up its command.
  Use a distinct close icon with a warning on hover or keyboard focus.
  Keep Problems, sessions and tools on one row. At 475 px show the
  command or shell state under each name. Keep the project visible
  while paging through whole tabs. The native terminal picker lists each
  session's command and state. The New button stays under the pointer.
- Export flushes editor writes, then downloads the owner's consistent read
  (ADR-0278, ADR-0667). Stopping to export could interrupt a Vite dependency scan.
  Keep the standalone-server restriction when only a shell server is running.
  Import replaces the tree and still requires a stopped workspace.
- Keep the single project chooser of ADR-0165. Use searchable rows for starters
  and projects, retain setup costs, scratch actions, recovery and storage state.
  Escape dismisses either search. Before opening a project it clears the query.

## Consequences

The page stays tall through terminal resizes. Long terminal rows wrap earlier.
A narrow pane can scroll horizontally on fixed-width sites. The file drawer costs an action. Returning
to a wider viewport restores the user's desktop sizes.
