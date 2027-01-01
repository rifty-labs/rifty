# Red rows of before-act-<mutant>-<file>.json: duration and first failure message. argv[1:] = mutants.
import json, os, re, sys
E = os.path.dirname(os.path.abspath(__file__))
for m in sys.argv[1:]:
    for f in os.environ.get('FILES', 'protocol limits child-trust host-functions-acceptance').split():
        p = f'{E}/before-act-{m}-{f}.json'
        if not os.path.exists(p): print(f'## {m} {f}: no report'); continue
        rows = [a for t in json.load(open(p))['testResults'] for a in t['assertionResults']]
        red = [a for a in rows if a['status'] == 'failed']
        to = [a for a in red if re.search(r'Test timed out|harness bound', a['failureMessages'][0])]
        print(f'## {m} {f}: red {len(red)}/{len(rows)}, of them test timeout {len(to)}')
        for a in red:
            msg = re.sub(r'\x1b\[[0-9;]*m', '', a['failureMessages'][0]).split('\n    at ')[0]
            print(f"  - {a['title'][:110]} [{(a.get('duration') or 0) / 1000:.1f} s]: {' '.join(msg.split())[:300]}")
