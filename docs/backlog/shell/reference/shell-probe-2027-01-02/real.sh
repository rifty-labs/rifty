#!/bin/sh
# In the pinned ubuntu:24.04 (dash 0.5.12-6ubuntu5, debianutils 5.17build1, coreutils 9.4) with the host's
# GNU bash 5.3.9 mounted over /usr/bin/bash; /work a tmpfs. Usage: real.sh <cases.sh>
# cases.sh calls: typed NAME 'line' 'line'…  (an interactive bash on a pty, PS1='> ')
#                 run NAME 'cmd line'        (argv after NAME run in /work; stdout, stderr as 2|, [status])
mk() {
  cd /; rm -rf /work/* 2>/dev/null || true; cd /work; mkdir -p d d2 h bin
  printf '#!/no/such\necho x\n' > x; chmod 755 x
  printf 'echo nox\n' > nox; chmod 644 nox
  printf '#!/bin/bash -e\r\necho crlf-e\r\n' > cre; chmod 755 cre
  printf '#!/bin/bash \r\necho crsp\r\n' > crsp; chmod 755 crsp
  printf '#!/bin/bash\r\necho cr\r\n' > cr; chmod 755 cr
  printf '#!/bin/sh\necho ok\n' > ok; chmod 755 ok
  printf '#!/bin/sh\necho tool\n' > bin/tool; chmod 755 bin/tool
  ln -s /bin/ls bin/ls; ln -s /usr/bin/test bin/mytest; ln -s /usr/bin/cat bin/mycat
}
typed() {
  echo "## $1"; shift; mk
  for l in "$@"; do printf '%s\n' "$l"; done > /tmp/in; echo exit >> /tmp/in
  script -qec "env -i HOME=/work/h PATH=/usr/bin:/bin TERM=dumb PS1='> ' bash --norc --noprofile -i" /dev/null < /tmp/in 2>&1 \
    | tr -d '\r' | sed -n '/^> /,$p' | grep -v '^> exit$' | grep -v '^exit$'
}
run() {
  echo "## $1"; shift; mk
  env -i HOME=/work/h PATH=/usr/bin:/bin "$@" > /tmp/o 2> /tmp/e; s=$?
  cat /tmp/o; sed 's/^/2| /' /tmp/e | tr '\r' '~'; echo "[$s]"
}
. "$1"
