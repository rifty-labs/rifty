- An unsaved scratch is replaced or left only after `Discard unsaved scratch?`, also from a `?preset=` link and
  after a project failed to reopen (New from starter, opening a saved project); before, those replaced it without
  asking. Re-opening the scratch's own starter never replaces it, even when a release changed that starter's files.
  A scratch that failed to reopen can be saved: `Save scratch, then continue` saves it and continues,
  `Save as project` saves it and reports `Saved, but project open failed: …`; before, both did nothing.
