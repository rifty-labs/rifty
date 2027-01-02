import sys,collections
rd=lambda p:dict(l.rstrip('\n').split('\t',1) for l in open(p,encoding='utf8') if '\t' in l)
L=sys.argv[1]; N,B,H,O=(rd(f'{L}/{d}/levels.txt') for d in('node','base','head','old'))
print(len(N),len(B),len(H),len(O),'head = old:',sum(H.get(k)==O.get(k) for k in N))
c=collections.Counter(); w=collections.Counter(); ex={}
for k in N:
    n,b,h=N[k],B.get(k),H.get(k)
    s='same' if n==b==h else 'fixed' if h==n else 'WORSE' if b==n else 'bothSame' if b==h else 'changedBoth'; c[s]+=1
    if s=='WORSE':
        kind,use,form,inner,spec=k.split(' / '); g=(use,inner); w[g]+=1; ex.setdefault(g,(k,n,b,h))
print(dict(c)); 
for g,x in sorted(w.items()): print(x,g,ex[g])
