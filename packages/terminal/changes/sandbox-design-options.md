- Output arriving while the shell is idle replaces the prompt before repainting it.
  Startup logs no longer show stray prompt markers between lines. Clearing
  the display in separate cursor and erase writes no longer adds blank rows.
- After a screen clear, narrowing a terminal uses spare rows below the
  cursor to keep newly wrapped output visible. Scrolled history stays put.
- Hosts can set `fontSize` and `letterSpacing` in CSS pixels or by viewport width and choose xterm's
  `cursorInactiveStyle` without changing the default appearance.
