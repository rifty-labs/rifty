export const sedFiles = {
  'package.json': JSON.stringify({
    name: 'in-place',
    version: '1.0.0',
    scripts: { build: "sed -i.bck 's/^var /self./' es.js && rm -rf es.js.bck" },
    dependencies: { local: 'file:absent' },
  }),
  'es.js': 'var answer = 42;\n',
  'dep/package.json': JSON.stringify({ name: 'local', version: '1.0.0' }),
  'dep/index.js': "module.exports='installed'\n",
};
export const editManifest = "sed -i 's/file:absent/file:dep/' package.json";
export const buildLine = 'npm run --silent build && test ! -e es.js.bck && cat es.js';
export const checkInstall = `node -e "console.log(require('local'))"`;
