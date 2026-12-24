- Changed: `lstat`/`stat` of a directory in OPFS storage no longer looks at each of its entries; the
  store counts subdirectories (`nlink`) as they come and go.
