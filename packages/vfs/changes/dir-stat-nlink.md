- Changed: `lstat`/`stat` of a directory in OPFS storage no longer looks at each of its entries; the
  store counts subdirectories (`nlink`) as they come and go.
- Fixed: when the disk had no room for the stored tree and a read found a damaged segment meanwhile, the
  save was reported clean. It is now reported refused; the next save repairs the tree (ADR-0425).
