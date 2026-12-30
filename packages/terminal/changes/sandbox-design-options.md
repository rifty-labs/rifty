- Output arriving while the shell is idle replaces the prompt before repainting it.
  Startup logs no longer show stray prompt markers between lines. Clearing
  the display in separate cursor and erase writes no longer adds blank rows.
- After a screen clear, narrowing a terminal uses spare rows below the
  cursor to keep newly wrapped output visible. Scrolled history stays put.
- Characters keep their cell widths when the browser loads a new font
  subset after the first prompt.
- Hiding a terminal during a layout change preserves the input cursor.
- A host can supply a `promptHint` element beside the empty shell prompt.
  It stays out of the terminal buffer and exported output.
- Hosts can vary `letterSpacing` with viewport width and choose xterm's
  `cursorInactiveStyle` without changing the default appearance.
