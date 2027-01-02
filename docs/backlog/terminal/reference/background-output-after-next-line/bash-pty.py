"""The same cells in bash, interactive on a pty. stdin: {"cells": [...], "rounds": n}; stdout: one result a cell a round.
Called by probe.spec.ts. Lines are written to the pty as typed; bash's own echo of a line never holds a marker."""
import json, os, pty, select, sys, tempfile, threading, time


def one(cell, out, at):
    with tempfile.TemporaryDirectory(prefix="bg-out-") as cwd:
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(cwd)
            env = {"PATH": os.environ["PATH"], "HOME": cwd, "PS1": "$ ", "TERM": "dumb"}
            os.execvpe("bash", ["bash", "--norc", "--noprofile", "-i"], env)
        seen = ""

        def read(until, limit):
            nonlocal seen
            end = time.time() + limit
            while time.time() < end and not until():
                if select.select([fd], [], [], 0.05)[0]:
                    seen += os.read(fd, 65536).decode(errors="replace")

        def prompts():
            return seen.count("\n$ ") + seen.startswith("$ ")

        def line(text, limit=15):
            before = prompts()
            os.write(fd, text.encode() + b"\n")
            read(lambda: prompts() > before, limit)

        read(lambda: prompts() > 0, 5)
        line(cell["job"])
        if cell["when"] == "before":
            read(lambda: "OUT-seen" in seen and "ERR-seen" in seen, 10)
        marks = [len(seen)]
        if cell["next"] is not None:
            line(cell["next"])
        marks.append(len(seen))
        read(lambda: False, cell["rest"])
        marks.append(len(seen))
        line("")
        ran = os.path.exists(os.path.join(cwd, cell["file"]))
        os.write(fd, b"exit\nexit\n")
        try:
            read(lambda: False, 0.3)
        except OSError:
            pass
        os.close(fd)
        os.waitpid(pid, 0)
        out[at] = {"text": seen, "marks": marks, "ran": ran}


given = json.load(sys.stdin)
plan = given["cells"] * given["rounds"]
results = [None] * len(plan)
for start in range(0, len(plan), 24):
    batch = [threading.Thread(target=one, args=(c, results, start + i)) for i, c in enumerate(plan[start : start + 24])]
    for t in batch:
        t.start()
    for t in batch:
        t.join()
print(json.dumps(results))
