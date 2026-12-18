# Runs argv[1] with /bin/sh behind three 80x24 pseudo-terminals (stdin, stdout,
# stderr): a terminal session whose two output streams stay apart. Prints JSON.
import errno, fcntl, json, os, pty, select, struct, subprocess, sys, termios

pairs = [pty.openpty() for _ in range(3)]
for _, slave in pairs:
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
proc = subprocess.Popen(
    ['/bin/sh', '-c', sys.argv[1]], stdin=pairs[0][1], stdout=pairs[1][1], stderr=pairs[2][1]
)
for _, slave in pairs:
    os.close(slave)
out = {pairs[1][0]: b'', pairs[2][0]: b''}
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
        'stdout': out[pairs[1][0]].decode(),
        'stderr': out[pairs[2][0]].decode(),
    },
    sys.stdout,
)
