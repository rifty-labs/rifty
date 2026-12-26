| threads (0 = main) | pins | setting | n | RSS after, MiB | arena free after, MiB | arenas | wall ms (med) | CPU ms (med) |
|---:|---|---|---:|---|---|---:|---:|---:|
| 0 | no pins | glibc default | 2 | 62–170 | 12–120 | 6 | 393 | 554 |
| 0 | no pins | mmap_threshold 128 KiB | 2 | 51–51 | 1–1 | 6 | 978 | 1195 |
| 0 | pins | glibc default | 2 | 51–77 | 1–27 | 6 | 446 | 632 |
| 0 | pins | mmap_threshold 128 KiB | 2 | 51–51 | 1–1 | 6 | 1172 | 1390 |
| 1 | no pins | glibc default | 3 | 203–235 | 139–171 | 7 | 429 | 584 |
| 1 | no pins | mmap_threshold 128 KiB | 3 | 65–65 | 1–1 | 7 | 956 | 1177 |
| 1 | pins | glibc default | 3 | 148–173 | 84–109 | 7 | 400 | 538 |
| 1 | pins | mmap_threshold 128 KiB | 3 | 65–65 | 1–1 | 7 | 952 | 1148 |
| 4 | no pins | glibc default | 3 | 434–652 | 336–554 | 10 | 478 | 2343 |
| 4 | no pins | mmap_threshold 128 KiB | 3 | 100–100 | 2–2 | 10 | 1169 | 4351 |
| 4 | pins | glibc default | 3 | 578–753 | 480–656 | 10 | 483 | 2243 |
| 4 | pins | mmap_threshold 128 KiB | 3 | 100–100 | 2–2 | 10 | 1206 | 4500 |
| 16 | no pins | glibc default | 2 | 4402–5048 | 4174–4819 | 22 | 1276 | 15341 |
| 16 | no pins | mmap_threshold 128 KiB | 2 | 233–235 | 5–6 | 22 | 8281 | 28588 |
| 16 | pins | glibc default | 2 | 3996–4439 | 3768–4211 | 22 | 1824 | 19175 |
| 16 | pins | mmap_threshold 128 KiB | 2 | 234–235 | 5–6 | 22 | 3177 | 24648 |
