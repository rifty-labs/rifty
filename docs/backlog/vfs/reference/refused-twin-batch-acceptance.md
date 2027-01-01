# Acceptance rows of `replica-retry-refused-batch-in-order`

Append to `packages/workbench/src/workers/twin-cache-disk.fault.test.ts`: its helpers are all there. Red on
`main` at `03edf5bf6d` and on #2207, 2026-12-31 (4 of 4). The rows "keeps the only copy of a big file" of that
file must stay green beside them.

```ts
// E04: what a report listed as not saved yet is not what the disk refused on its own.
it('saves a small write held behind the disk, listed before the package, that shared its refused batch', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  const data = `${dirname(dirname(one.main))}/data.db`;
  one.authority.writeFileSync(data, encoder.encode('old'));
  expect(await failed(one.fsSync)).toBe(0);
  one.onTarball(() => {
    files.pause();
    one.authority.writeFileSync(`${dirname(one.main)}/earlier`, encoder.encode('earlier'));
    void one.fsSync.flush();
    // Behind the held write: the report after the download lists it.
    one.authority.writeFileSync(data, encoder.encode('new'));
  });
  const loading = one.load();
  const refused = expect(loading).rejects.toThrow(/no room on the disk/);
  await pastReport(one.fsSync, loading);
  await cacheWritten(storeOf(one));
  files.limit(1024 * 1024);
  files.resume();
  await refused;
  expect(await failed(one.fsSync)).toBe(0);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, data)).toBe('new');
  await two.leave();
});

it('saves a small rewrite of a file the disk refused before, that shared the refused batch', async () => {
  const files = disk();
  const one = await page(files);
  const again = `${dirname(dirname(one.main))}/again`;
  files.limit(1024 * 1024);
  one.authority.writeFileSync(again, new Uint8Array(2 * 1024 * 1024));
  expect(await failed(one.fsSync)).toBe(1);
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(files, storeOf(one), served, () => {
    one.authority.writeFileSync(again, encoder.encode('rewritten'));
  });
  await refused;
  expect(files.batches.some((paths) => paths.includes(again) && paths.some(ofCache))).toBe(true);
  expect(await failed(one.fsSync)).toBe(0);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, again)).toBe('rewritten');
  await two.leave();
});

// Finding 2.
it('saves a small file of the refused batch past a file too big for the disk written after it', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(
    files,
    storeOf(one),
    served,
    () => {
      files.limit(1024 * 1024);
      one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    },
    // A batch of its own, between the refused one and the cache's removal.
    () => {
      one.authority.writeFileSync(`${root}/big`, new Uint8Array(2 * 1024 * 1024));
      void one.fsSync.flush();
    },
  );
  await refused;
  const report = await one.fsSync.flush();
  expect(report.failures.map((failure) => failure.path)).toEqual([`${root}/big`]);
  one.fsSync.closeAll();
  resetSyncMirror();

  const { fsSync: later } = await installOpfsFs(files.directory, { layout: 'replica' });
  expect(text(later, `${root}/data.db`)).toBe('new');
  later.closeAll();
});

it('saves the small file of one refused cache beside the big one of another', async () => {
  const files = disk();
  const { fsSync, save: make, signal } = await side(files);
  const save = make();
  const [a, b] = ['/.rifty-twins+a', '/.rifty-twins+b'] as const;
  for (const dir of [a, b]) {
    fsSync.mkdirSync(dir);
    expect(await save.flush(dir, signal)).toBeNull();
  }
  files.limit(MB);
  fsSync.writeFileSync('/small', encoder.encode('small'));
  fsSync.writeFileSync(`${a}/package`, new Uint8Array(2 * MB));
  expect(await save.flush(a, signal)).toMatch(/no room/);
  // `b` begins once `small` is refused: to it `small` was unsaved before.
  expect(await save.flush(b, signal)).toBeNull();
  fsSync.writeFileSync('/big', new Uint8Array(2 * MB));
  fsSync.writeFileSync(`${b}/package`, new Uint8Array(2 * MB));
  expect(await save.flush(b, signal)).toMatch(/no room/);
  for (const dir of [a, b]) {
    fsSync.rmSync(dir, { recursive: true });
    fsSync.mkdirSync(dir);
  }
  await Promise.all([save.refused(b), save.refused(a)]);
  expect(await unsaved(fsSync)).toEqual(['/big']);
  fsSync.closeAll();
});

// The refused cache's own paths leave the report though a big file shares the batch of its removal.
it('empties the refused cache though a big file shares the batch of its removal', async () => {
  const files = disk();
  const { fsSync, save: make, signal } = await side(files);
  const save = make();
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  expect(await save.flush(dir, signal)).toBeNull();
  files.limit(MB);
  fsSync.writeFileSync(`${dir}/package`, new Uint8Array(2 * MB));
  expect(await save.flush(dir, signal)).toMatch(/no room/);
  fsSync.writeFileSync('/big', new Uint8Array(2 * MB));
  fsSync.rmSync(dir, { recursive: true });
  fsSync.mkdirSync(dir);
  await save.refused(dir);
  expect(await unsaved(fsSync)).toEqual(['/big']);
  fsSync.closeAll();
});
```

The last row, red on `main` too, was run in #2207's third round (`25072c90b8`), not with the four.
