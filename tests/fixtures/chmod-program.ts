// Exercise the program lookup in child_process, including a space in the file name.
export const CHMOD_PROGRAM = `const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = 'built tool.sh';
fs.writeFileSync(path, '#!/bin/sh\\necho ready\\n', {mode: 0o644});
execFile('chmod', ['+x', path], (error) => {
  if (error) throw error;
  console.log((fs.statSync(path).mode & 0o777).toString(8));
});
`;
