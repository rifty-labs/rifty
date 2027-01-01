#!/usr/bin/env python3
"""compare.py <node run 1,2,3> <main> <branch>: outputs of one script. Counts the rows Node gives the same in 3 runs; prints each where main is as Node and the branch is not. `missing`: a run was cut short."""
import sys


def rows(path):
    return dict(line.rstrip("\n").split(": ", 1) for line in open(path) if ": " in line)


n1, n2, n3, main, branch = map(rows, sys.argv[1:6])
count = dict.fromkeys(("all as Node", "brought to Node", "as main, not Node", "changed, not Node", "BROKEN", "Node varies", "missing"), 0)
runs = (n1, n2, n3, main, branch)
for key in dict.fromkeys(key for run in runs for key in run):
    if any(key not in run for run in runs):
        count["missing"] += 1
        continue
    node = n1[key]
    if not node == n2[key] == n3[key]:
        count["Node varies"] += 1
        continue
    m, b = main[key], branch[key]
    kind = (
        ("all as Node" if m == node else "brought to Node") if b == node
        else "BROKEN" if m == node
        else "as main, not Node" if b == m
        else "changed, not Node"
    )
    count[kind] += 1
    if kind == "BROKEN":
        print(f"{key}\n  node   {node}\n  main   {m}\n  branch {b}")
print(count)
