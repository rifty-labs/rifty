# Measurement only: every commit of the replica tells the page what it wrote.
p='packages/vfs/src/opfs-replica-store.ts'
s=open(p).read()
a="    await writeNative(this.root, HEAD, await encodeHead(segments));\n"
assert s.count(a)==1
s=s.replace(a,a+"    new BroadcastChannel('replica-measure').postMessage({ base, bytes: encoded.bytes.length, segments: segments.length, was: this.#segments.length });\n")
open(p,'w').write(s)
