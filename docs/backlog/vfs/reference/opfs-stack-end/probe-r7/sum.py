import sys,json,glob,collections
t=collections.defaultdict(collections.Counter); n=collections.Counter()
for f in glob.glob(sys.argv[1]+'/out/*.txt'):
  for l in open(f):
    if l[0]!='{': continue
    x=json.loads(l); k=(x['state'],x['layout'],x['tree']); n[k]+=1
    for c,v in x.items():
      if isinstance(v,int) and c!='warm': t[k][c]+=v
for k in sorted(t): print(*k,f'{n[k]} cases',dict(t[k]))
