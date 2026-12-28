import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { LINK, ROOT, recordBundleInputs } from './third-party-notices.mjs';

// Import the installed renderer's CSS as text without requiring a host CSS loader.
const root = join(ROOT, 'packages/react');
const css = createRequire(join(root, 'package.json')).resolve('@xterm/xterm/css/xterm.css');
const output = join(root, 'dist/xterm-styles.js');
const styles = await readFile(css, 'utf8');
await writeFile(output, `export const styles = ${JSON.stringify(styles)};\n${LINK}\n`);
recordBundleInputs(root, { [output]: [relative(ROOT, css)] }, { reset: true });
