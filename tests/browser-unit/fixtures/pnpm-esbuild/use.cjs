(async () => {
  for (const name of ['esbuild', 'esbuild-18']) {
    const esbuild = require(name);
    const { code } = esbuild.transformSync('enum A { x = 1 } export const a: number = A.x', {
      loader: 'ts',
      minify: true,
    });
    const { outputFiles } = await esbuild.build({
      stdin: { contents: 'import { b } from "./b.ts"; console.log(b)', resolveDir: __dirname },
      bundle: true,
      write: false,
    });
    console.log(JSON.stringify([esbuild.version, code, outputFiles[0].text]));
    await esbuild.stop?.();
  }
})();
