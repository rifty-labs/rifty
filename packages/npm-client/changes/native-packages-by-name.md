- `npm install` and `npm ci` name a required package that has native builds only (`oxlint`, `@biomejs/biome`, `cypress`,
  `better-sqlite3`, …): `oxlint@1.100.0 has only native builds and will not run here`. An optional one is not told of.
- Without cross-origin isolation `npm install` warns that a required `sharp` will not run, as it does of rolldown.
