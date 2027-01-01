### Fixed

- The terminal and a name with `/` in bash (`bash -c ./tool`, `exec ./tool`, a bash file's `./tool`) stop at a file whose `#!` interpreter does not start with bash's 126 and its words (`first/tool: /usr/bin/python3: bad interpreter: No such file or directory`), not sh's 127.
