import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';

const CLONE: VerbOptions = {
  verb: 'clone',
  usage: 'usage: git clone [<options>] [--] <repo> [<dir>]\n',
  names: {
    verbose: 'v',
    quiet: 'q',
    progress: '',
    'reject-shallow': '',
    'no-checkout': 'n',
    checkout: '',
    bare: '',
    mirror: '',
    local: 'l',
    'no-hardlinks': '',
    hardlinks: '',
    shared: 's',
    'recurse-submodules': '?',
    recursive: '?',
    jobs: 'j=',
    template: '=',
    reference: '=',
    'reference-if-able': '=',
    dissociate: '',
    origin: 'o=',
    branch: 'b=',
    revision: '=',
    'upload-pack': 'u=',
    depth: '=',
    'shallow-since': '=',
    'shallow-exclude': '=',
    'single-branch': '',
    tags: '',
    'shallow-submodules': '',
    'separate-git-dir': '=',
    'ref-format': '=',
    config: 'c=',
    'server-option': '=',
    ipv4: '4',
    ipv6: '6',
    filter: '=',
    'also-filter-submodules': '',
    'remote-submodules': '',
    sparse: '',
    'bundle-uri': '=',
  },
};

interface ClonePlan {
  readonly url: string;
  readonly dir?: string;
  readonly quiet: boolean;
  readonly depth?: number;
  readonly singleBranch: boolean;
  readonly noTags: boolean;
}

export function parseClone(args: readonly string[]): ClonePlan {
  const { options, operands } = parseOptions(CLONE, args.slice(1));
  const on: Record<string, boolean> = { quiet: false, tags: true };
  let depth: number | undefined;
  for (const { name, value = '' } of options) {
    const bare = name.replace(/^no-/, '');
    if (bare === 'single-branch' || Object.hasOwn(on, bare)) on[bare] = bare === name;
    else if (name === 'depth') {
      depth = Number.parseInt(value, 10);
      if (!(depth > 0)) throw new GitUsageError(`depth ${value} is not a positive number`, 128);
    } else throw lacking(CLONE, name);
  }
  const [url, dir, more] = operands;
  if (more !== undefined) throw new GitUsageError(`fatal: Too many arguments.\n\n${CLONE.usage}`);
  if (url === undefined)
    throw new GitUsageError(`fatal: You must specify a repository to clone.\n\n${CLONE.usage}`);
  return {
    url,
    quiet: on.quiet === true,
    singleBranch: on['single-branch'] ?? depth !== undefined,
    noTags: !on.tags,
    ...(dir === undefined ? {} : { dir }),
    ...(depth === undefined ? {} : { depth }),
  };
}
