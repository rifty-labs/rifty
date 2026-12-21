# Runs a line with /bin/sh as a Workbench terminal line runs (ADR-0619): stdout and stderr on two
# 80x24 pseudo-terminals, kept apart; stdin a pipe (`input` written, then closed; absent: left
# open). Reads {"line", "env", "input"?} as JSON on stdin (`env`: the line's exact env; Python's
# own, under a C locale, has the LC_CTYPE=C.UTF-8 its PEP 538 coercion adds). Prints JSON.
# SIGTERM (a caller's timeout) kills the line's whole process group.
import errno, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios

config = json.load(sys.stdin)
pairs = [pty.openpty() for _ in range(2)]
for _, slave in pairs:
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
proc = subprocess.Popen(
    ['/bin/sh', '-c', config['line']],
    stdin=subprocess.PIPE,
    stdout=pairs[0][1],
    stderr=pairs[1][1],
    env=config['env'],
    start_new_session=True,
)


def stop(_signum, _frame):
    os.killpg(proc.pid, signal.SIGKILL)
    sys.exit(124)


signal.signal(signal.SIGTERM, stop)
for _, slave in pairs:
    os.close(slave)
if 'input' in config:
    try:
        proc.stdin.write(config['input'].encode())
    except BrokenPipeError:
        pass
    proc.stdin.close()
out = {pairs[0][0]: b'', pairs[1][0]: b''}
reading = set(out)
while reading:
    for fd in select.select(list(reading), [], [])[0]:
        try:
            data = os.read(fd, 65536)
        except OSError as error:  # EIO once every slave descriptor is closed
            if error.errno != errno.EIO:
                raise
            data = b''
        if data:
            out[fd] += data
        else:
            reading.discard(fd)
json.dump(
    {
        'code': proc.wait(),
        'stdout': out[pairs[0][0]].decode(),
        'stderr': out[pairs[1][0]].decode(),
    },
    sys.stdout,
)
