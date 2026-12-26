import { sourceMapFiles } from '../../../tools/node-parity-runner/cases/modules/source-map-files.ts';
import {
  SOURCE_MAPS_API,
  SOURCE_MAPS_ESM,
  SOURCE_MAPS_FATAL,
  schemeFiles,
} from '../../../tools/node-parity-runner/cases/modules/source-map-programs.ts';
import type { NodeFileProgram } from './node-file-programs.ts';

// ADR-0670: mapped stacks a program prints, and the fatal report of a mapped file whose source is
// not there (`dist` deployed without `src`) or is a bundler's own scheme.
export const sourceMapPrograms: readonly NodeFileProgram[] = [
  {
    name: 'source-maps-stacks',
    files: { ...sourceMapFiles, 'main.js': SOURCE_MAPS_API },
    argv: ['main.js'],
  },
  {
    name: 'source-maps-esm',
    files: { ...sourceMapFiles, 'main.mjs': SOURCE_MAPS_ESM },
    argv: ['main.mjs'],
  },
  {
    name: 'source-maps-fatal',
    files: {
      ...Object.fromEntries(
        Object.entries(sourceMapFiles).filter(([name]) => name.includes('/tsc/service')),
      ),
      'main.js': `process.setSourceMapsEnabled(true);\n${SOURCE_MAPS_FATAL}`,
    },
    argv: ['main.js'],
  },
  {
    name: 'source-maps-fatal-scheme',
    files: {
      ...schemeFiles,
      'main.js': `process.setSourceMapsEnabled(true);\n${SOURCE_MAPS_FATAL.replaceAll('/tsc/', '/scheme/')}`,
    },
    argv: ['main.js'],
  },
];
