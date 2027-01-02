"""table.py <dir>: main-raw.json and prototype-raw.json of order.spec.ts -> what each screen shows, in order, beside bash's
(each distinct order over the rounds). `$ x`: a typed line; `[1] Done`: the notice; bare prompts left out."""
import json, re, sys
D = sys.argv[1]; M = json.load(open(D + '/main-raw.json')); P = json.load(open(D + '/prototype-raw.json'))
cells = M['cells']
ansi = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]')
def events(screen, c):
    typed = {t for t in [*c['jobs'], c['next'] or '', 'echo END'] if t}; out = []; run = []
    def flush():
        nonlocal run
        if run: out.append(f'{run[0]}..{run[-1]}' if run == list(range(run[0], run[0] + len(run))) else 'NUMBERS ' + ','.join(map(str, run)))
        run = []
    for row in ansi.sub('', screen).split('\n'):
        prompt = re.match(r'[>$] ?(?=\S)', row.strip()); row = re.sub(r'^[>$](\s|$)', '', row.strip()).strip()
        if not row: continue
        if row.isdigit(): run.append(int(row)); continue
        flush()
        if row in typed: out.append('$ job' if row == c['jobs'][0] else '$ job2' if row in c['jobs'] else '$ ' + row)
        elif re.fullmatch(r'\[\d\] \d+', row): out.append(row[:3])
        elif m := re.match(r'(\[\d\])[+-]?\s+(Running|Done|Terminated|Exit \d+)', row): out.append(f'{m[1]} {m[2]}')
        elif re.match(r'\( ?sleep', row): out.append('(job text)')
        else: out.append(row.replace(f".{c['id']}", ''))
    flush(); return out
def seqs(raw, n, rounds, i, c, key=None):
    return [events(raw[r * n + i] if key is None else raw[r * n + i][key], c) for r in range(rounds)]
def uniq(l): return list(dict.fromkeys(' ¦ '.join(x) for x in l))
def toks(c): return [t.split('.')[0] for t in c['tokens']] + (['1..200'] if 'many' in c['name'] else [])
foreign = re.compile(r'^(?:[>$] ?)?([ABaOZ]\d\.\d+)\s*$', re.M)
summary = {}; lines = []; worse = []
rank = lambda t: 0 if t == 'as bash' else 1 if t.startswith('all') else 2
for i, c in enumerate(cells):
    m, p = (seqs(x['rifty'], len(cells), M['ROUNDS'], i, c, 'screen') for x in (M, P))
    b = seqs(M['bash'], len(M['bashCells']), M['BASH_ROUNDS'], M['bashCells'].index(c['id']), c) if c['id'] in M['bashCells'] else []
    shown = lambda ss: min((sum(t in s for t in toks(c)) for s in ss), default=0)
    full = len(toks(c)); bs, ms, ps = uniq(b), uniq(m), uniq(p)
    bad = [x for X in (M, P) for r in range(3) for k in ('screen', 'second') if (t := X['rifty'][r * len(cells) + i][k]) for x in foreign.findall(ansi.sub('', t)) if not x.endswith(f".{c['id']}") or k == 'second']
    def like(ss): return 'as bash' if bs and all(s in bs for s in ss) else 'all shown, other order' if shown([s.split(' ¦ ') for s in ss]) == full else f'shown {shown([s.split(" ¦ ") for s in ss])} of {full}'
    a, z = like(ms), like(ps); worse += [c['name']] if rank(z) > rank(a) else []
    key = f'main {a} -> prototype {z}' if bs else f'(no bash) main {a} -> prototype {z}'
    summary.setdefault(re.sub(r'shown \d of \d', 'not all shown', key), []).append(c['name'])
    lines += [f"## {c['name']}: main {a} -> prototype {z}" + (f"  FALSE {bad}" if bad else ''), *(f'  bash  {s}' for s in bs), *(f'  main  {s}' for s in ms), *(f'  proto {s}' for s in ps)]
print(f"{len(cells)} cells; rifty {M['ROUNDS']} rounds each, bash {M['BASH_ROUNDS']}; output of another cell's job, or on the second tab: {sum('FALSE' in l for l in lines)}; worse on the prototype than on main: {len(worse)}")
for k, v in summary.items(): print(f'{len(v):3} {k}\n      ' + '; '.join(v))
print(); print('\n'.join(lines))
