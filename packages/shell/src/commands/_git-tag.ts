import { type GitIdentity, TagRefusal, configBoolean, type makeGit } from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { tidy } from './_git-message.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';

type Git = ReturnType<typeof makeGit>;

const TAG: VerbOptions = {
  verb: 'tag',
  usage:
    'usage: git tag [-a | -s | -u <key-id>] [-f] [-m <msg> | -F <file>] [-e]\n' +
    '               [(--trailer <token>[(=|:)<value>])...]\n' +
    '               <tagname> [<commit> | <object>]\n' +
    '   or: git tag -d <tagname>...\n' +
    '   or: git tag [-n[<num>]] -l [--contains <commit>] [--no-contains <commit>]\n' +
    '               [--points-at <object>] [--column[=<options>] | --no-column]\n' +
    '               [--create-reflog] [--sort=<key>] [--format=<format>]\n' +
    '               [--merged <commit>] [--no-merged <commit>] [<pattern>...]\n' +
    '   or: git tag -v [--format=<format>] <tagname>...\n',
  names: {
    list: 'l',
    lines: 'n?',
    delete: 'd',
    verify: 'v',
    annotate: 'a',
    message: 'm=',
    file: 'F=',
    trailer: '=',
    edit: 'e',
    sign: 's',
    cleanup: '=',
    'local-user': 'u=',
    force: 'f',
    'create-reflog': '',
    column: '?',
    contains: '=',
    merged: '=',
    'omit-empty': '',
    sort: '=',
    'points-at': '=',
    format: '=',
    color: '?',
    'ignore-case': 'i',
  },
};

type TagPlan =
  | { readonly kind: 'list' }
  | { readonly kind: 'delete'; readonly names: string[] }
  | {
      readonly kind: 'create';
      readonly name: string;
      readonly object?: string;
      readonly message?: string;
      readonly force: boolean;
      /** Unless `tag.gpgSign` is overruled. */
      readonly sign: boolean;
      readonly annotate: boolean;
    };

function parseTag(args: readonly string[]): TagPlan {
  const { options, operands } = parseOptions(TAG, args.slice(1));
  const on = { delete: false, annotate: false, force: false };
  let messages: string[] | undefined;
  let sign = true;
  for (const { name, value = '' } of options) {
    const bare = name.replace(/^no-/, '');
    if (Object.hasOwn(on, bare)) on[bare as keyof typeof on] = bare === name;
    else if (name === 'message') messages = [...(messages ?? []), value];
    else if (name === 'no-sign') sign = false;
    else if (name !== 'no-column') throw lacking(TAG, name);
  }
  const making = on.annotate || on.force || messages !== undefined;
  if (making && (on.delete || operands.length === 0)) throw new GitUsageError(TAG.usage);
  if (on.delete) return { kind: 'delete', names: operands };
  if (operands.length === 0) return { kind: 'list' };
  const [name = '', object, extra] = operands;
  if (extra !== undefined) throw new GitUsageError('too many arguments', 128);
  if (on.annotate && messages === undefined) throw lacking(TAG, 'editor');
  return {
    kind: 'create',
    name,
    force: on.force,
    sign,
    annotate: on.annotate,
    ...(object === undefined ? {} : { object }),
    ...(messages === undefined
      ? {}
      : { message: tidy(messages.join('\n\n').replace(/^#.*(\n|$)/gm, '')) }),
  };
}

/** Whether these `git tag` arguments create or delete a tag; false for a list and a refusal. */
export function tagMayWrite(args: readonly string[]): boolean {
  try {
    const plan = parseTag(args);
    return plan.kind === 'create' || (plan.kind === 'delete' && plan.names.length > 0);
  } catch {
    return false;
  }
}

async function create(
  g: Git,
  { name, object, message, force, sign, annotate }: Extract<TagPlan, { kind: 'create' }>,
  { stdout, stderr }: CommandContext,
  tagger: () => Promise<GitIdentity>,
): Promise<number> {
  const signs = async (key: string) =>
    configBoolean((await g.getConfig(`tag.${key}`, 'true')) ?? 'false') !== false;
  if (sign && (await signs('gpgSign'))) throw lacking(TAG, 'gpgSign');
  // git: `-a` on the line overrules this one, `--no-sign` does not.
  if (message !== undefined && !annotate && (await signs('forceSignAnnotated')))
    throw lacking(TAG, 'forceSignAnnotated');
  const oid = () => g.resolveRef(`refs/tags/${name}`);
  const old = (await g.listTags()).includes(name) ? await oid() : undefined;
  const { nested } = await g.createTag({
    name,
    force,
    ...(object === undefined ? {} : { object }),
    ...(message === undefined ? {} : { annotated: true, message, tagger: await tagger() }),
  });
  if (nested && configBoolean((await g.getConfig('advice.nestedTag', 'true')) ?? 'true') !== false)
    stderr.write(
      [
        'You have created a nested tag. The object referred to by your new tag is',
        'already a tag. If you meant to tag the object that it points to, use:',
        '',
        `\tgit tag -f ${name} ${object}^{}`,
        'Disable this message with "git config set advice.nestedTag false"',
      ]
        .map((text) => (text === '' ? 'hint:\n' : `hint: ${text}\n`))
        .join(''),
    );
  if (old !== undefined && old !== (await oid()))
    stdout.write(`Updated tag '${name}' (was ${old.slice(0, 7)})\n`);
  return 0;
}

export async function doTag(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  tagger: () => Promise<GitIdentity>,
): Promise<number> {
  try {
    const plan = parseTag(args);
    if (plan.kind === 'create') return await create(g, plan, ctx, tagger);
    const tags = await g.listTags();
    if (plan.kind === 'list') {
      ctx.stdout.write(tags.map((tag) => `${tag}\n`).join(''));
      return 0;
    }
    let status = 0;
    const found = plan.names.filter((name) => {
      if (tags.includes(name)) return true;
      ctx.stderr.write(`error: tag '${name}' not found.\n`);
      status = 1;
      return false;
    });
    const twice = found.find((name, i) => found.indexOf(name) !== i);
    if (twice !== undefined) {
      ctx.stderr.write(
        `error: could not delete references: multiple updates for ref 'refs/tags/${twice}' not allowed\n`,
      );
      return 1;
    }
    for (const name of found) {
      const oid = await g.resolveRef(`refs/tags/${name}`);
      await g.deleteTag(name);
      ctx.stdout.write(`Deleted tag '${name}' (was ${oid.slice(0, 7)})\n`);
    }
    return status;
  } catch (error) {
    const refusal = error instanceof TagRefusal ? new GitUsageError(error.message, 128) : error;
    return renderCheckoutOrFatal(refusal, ctx);
  }
}
