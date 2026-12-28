import type { makeGit } from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutOrFatal } from './_git-checkout.ts';
import { type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { readPaths, relative } from './_git-pathspec.ts';
import { quotePath, quotesHigh } from './_git-quote.ts';

const LIST: VerbOptions = {
  verb: 'ls-files',
  usage: 'usage: git ls-files [<options>] [<file>...]\n',
  names: {
    z: 'z',
    t: 't',
    v: 'v',
    f: 'f',
    cached: 'c',
    deleted: 'd',
    modified: 'm',
    others: 'o',
    ignored: 'i',
    stage: 's',
    unmerged: 'u',
    killed: 'k',
    directory: '',
    'empty-directory': '',
    eol: '',
    exclude: 'x=',
    'exclude-from': 'X=',
    'exclude-per-directory': '=',
    'exclude-standard': '',
    'full-name': '',
    'error-unmatch': '',
    'with-tree': '=',
    'recurse-submodules': '',
    abbrev: '?',
    debug: '',
    deduplicate: '',
    sparse: '',
    format: '=',
  },
};

export async function doLsFiles(
  g: ReturnType<typeof makeGit>,
  args: string[],
  ctx: CommandContext,
  map: PathspecMapper,
) {
  try {
    const { options, operands } = parseOptions(LIST, args.slice(1));
    const flags = new Set<string>();
    for (const { name } of options) {
      const key = name.replace(/^no-/, '');
      if (
        ![
          'z',
          't',
          'cached',
          'others',
          'modified',
          'deleted',
          'exclude-standard',
          'full-name',
        ].includes(key)
      )
        throw lacking(LIST, name);
      if (name === key) flags.add(key);
      else flags.delete(key);
    }
    const others = flags.has('others');
    const modified = flags.has('modified');
    const deleted = flags.has('deleted');
    const cached = flags.has('cached') || !(others || modified || deleted);
    const { matches, excludes } = readPaths('ls-files', operands, map);
    const rows = await g.lsFiles({
      cached,
      others,
      modified,
      deleted,
      standard: flags.has('exclude-standard'),
      matches,
      excludes,
    });
    const from = flags.has('full-name') ? '.' : map('.').replace(/\/$/, '');
    const nul = flags.has('z');
    const high = !nul && (await quotesHigh(g));
    ctx.stdout.write(
      rows
        .map(({ path, tag }) => {
          const name = relative(from, path);
          return (
            (flags.has('t') ? `${tag} ` : '') + (nul ? `${name}\0` : `${quotePath(name, high)}\n`)
          );
        })
        .join(''),
    );
    return 0;
  } catch (e) {
    return renderCheckoutOrFatal(e, ctx);
  }
}
