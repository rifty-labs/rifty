- The preview of a server that takes over 4 s for every page starts to load on its first answer, not after ~100 s: in
  the first 90 s a probe out of time is no longer given up (its answer was thrown away; Reload began the wait again),
  the next one goes beside it. A port that refuses every connection is asked ever less often after that, not every
  0.4 s for as long as it is listed. A server that is slow only at first can be shown later than before
  (`docs/public/compat/process.md`, "Preview of a server that is slow at first").
