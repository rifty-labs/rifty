- The preview of a server that takes over 4 s for every page opens when it answers, not after ~100 s: a probe out of
  time is no longer given up (its answer was thrown away and the count began again, Reload included); the next one
  goes beside it. A port that refuses every connection is asked ever less often after 90 s, at most 5 s apart, not
  every 0.4 s for as long as it is listed. The "not answered yet" notice comes at 90 s, not after the probe out then.
