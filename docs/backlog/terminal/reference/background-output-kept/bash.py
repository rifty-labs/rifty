"""cells (stdin JSON {cells, rounds}) typed at bash, interactive on an 80x24 pty; stdout: raw terminal bytes per cell per round."""
import fcntl, json, os, pty, re, select, struct, sys, tempfile, termios, threading, time
P = re.compile(r"(?:^|\n)\$ ")
def one(cell, out, at):
    with tempfile.TemporaryDirectory(prefix="bg-kept-") as cwd:
        for n, t in cell["files"].items(): open(os.path.join(cwd, n), "w").write(t)
        open(os.path.join(cwd, ".inputrc"), "w").write("set enable-bracketed-paste off\n")
        pid, fd = pty.fork()
        if pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0)); os.chdir(cwd)
            os.execvpe("bash", ["bash", "--norc", "--noprofile", "-i"], {"PATH": os.environ["PATH"], "HOME": cwd, "PS1": "$ ", "TERM": "xterm", "INPUTRC": cwd + "/.inputrc"})
        s = [""]
        def read(until, limit):
            end = time.time() + limit
            while time.time() < end and not until():
                if select.select([fd], [], [], 0.02)[0]: s[0] += os.read(fd, 65536).decode(errors="replace")
        n = lambda: len(P.findall(s[0]))
        def line(t, key=None):
            was = n(); os.write(fd, t.encode() + b"\r")
            if key is not None: read(lambda: False, key); os.write(fd, b"\x03")
            read(lambda: n() > was, 15)
        read(lambda: n() > 0, 5)
        for j in cell["jobs"]: line(j, cell.get("first"))
        t0 = time.time()
        if cell["when"] == "before": read(lambda: all(re.search(r"(?:^|\n|\$ )" + re.escape(t) + r"\r", s[0]) for t in cell["tokens"]), 4)
        if cell["other"] is None and cell["next"] is not None: line(cell["next"], cell["key"])
        read(lambda: False, max(0.3, cell["until"] - (time.time() - t0)))
        line(""); line("echo END")
        os.write(fd, b"exit\rexit\r")
        try: read(lambda: False, 0.2)
        except OSError: pass
        os.close(fd); os.waitpid(pid, 0)
        i = s[0].rfind("END\r\n"); out[at] = s[0][: i + 5]
g = json.load(sys.stdin); plan = g["cells"] * g["rounds"]; res = [None] * len(plan)
for a in range(0, len(plan), 30):
    ts = [threading.Thread(target=one, args=(c, res, a + i)) for i, c in enumerate(plan[a:a + 30])]
    [t.start() for t in ts]; [t.join() for t in ts]
print(json.dumps(res))
