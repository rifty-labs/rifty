// Node keeps pool completions until an exit actually terminates the process.
export const exitRoutes = ['throw', 'nested', 'replace'] as const;
export function exitProgram(route: string) {
  return `
    const fs = require('node:fs');
    const seen = [];
    const report = (name, ok) => {
      seen.push(name + '=' + ok);
      if (seen.length === 3) console.log('L|' + seen.sort().join(','));
    };
    fs.stat(process.argv[1], (e,s) => report('stat', !e && s.isFile()));
    fs.readFile(process.argv[1], (e,b) => report('read', !e && b.length > 0));
    require('node:zlib').gzip('abc', (e,b) => report('gzip', !e && b.length === 23));
    const original = process.reallyExit;
    process.once('exit', () => {
      console.log('L|exit');
      if ('${route}' === 'nested') process.exit(4);
      if ('${route}' === 'throw') throw Error('called off');
      process.reallyExit = () => {};
    });
    try { process.exit(3); }
    catch (e) { if (e.message !== 'called off') throw e; }
    process.reallyExit = original;
    process._exiting = false;
    console.log('L|alive');
  `;
}
