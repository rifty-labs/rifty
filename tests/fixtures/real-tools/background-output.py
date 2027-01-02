# One cell of background-output.ts typed into interactive bash on an 80x24 pty, in a directory of its own.
# stdin: a cell as JSON; stdout: {"text": the pty's bytes, "marks": [as the next line was typed, as it ended]}.
import fcntl, json, os, pty, select, struct, sys, tempfile, termios, time

cell = json.load(sys.stdin)
with tempfile.TemporaryDirectory(prefix="rifty-bg-output-") as cwd:
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
        os.chdir(cwd)
        env = {"PATH": os.environ["PATH"], "HOME": cwd, "PS1": "$ ", "TERM": "dumb"}
        os.execvpe("bash", ["bash", "--norc", "--noprofile", "-i"], env)
    seen = ""

    def read(until, limit=15):
        global seen
        end = time.time() + limit
        while time.time() < end and not until():
            if select.select([fd], [], [], 0.02)[0]:
                seen += os.read(fd, 65536).decode(errors="replace")

    prompts = lambda: seen.count("\n$ ") + seen.startswith("$ ")

    def line(text, step):
        was, at = prompts(), len(seen)
        os.write(fd, text.encode() + b"\r")
        if step:
            read(lambda: step["after"] in seen[at:])
            os.write(fd, step["key"].encode())
        read(lambda: prompts() > was)

    read(lambda: prompts() > 0)
    for job in cell["jobs"]:
        line(job, cell.get("jobStep"))
    marks = [len(seen)]
    line(cell["next"], cell.get("nextStep"))
    marks.append(len(seen))
    if cell.get("goAfter"):
        open(os.path.join(cwd, "go"), "w").close()
        # Its file too: the directory is removed after it.
        read(lambda: cell["last"] in seen and os.path.exists(os.path.join(cwd, cell["left"])))
    os.write(fd, b"exit\rexit\r")
    try:
        read(lambda: False, 0.3)
    except OSError:  # EIO: bash has gone
        pass
    os.close(fd)
    os.waitpid(pid, 0)
json.dump({"text": seen, "marks": marks}, sys.stdout)
