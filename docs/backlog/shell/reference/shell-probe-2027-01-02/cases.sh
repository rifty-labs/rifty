# --- cases-exec
typed 'exec bad interpreter' 'V=kept; cd d' 'exec ../x' 'echo "st=$? pwd=$PWD v=$V"'
typed 'exec no bit' 'V=kept; cd d' 'exec ../nox' 'echo "st=$? pwd=$PWD v=$V"'
typed 'exec not found' 'V=kept; cd d' 'exec nosuch' 'echo "st=$? pwd=$PWD v=$V"'
typed 'exec missing file' 'V=kept; cd d' 'exec ..//nofile' 'echo "st=$? pwd=$PWD v=$V"'
typed 'exec dir' 'V=kept; cd d' 'exec ../d' 'echo "st=$? pwd=$PWD v=$V"'
run 'bash -c ./d' bash -c ./d
run 'bash -c ./nofile' bash -c ./nofile
run 'bash -c .//nofile' bash -c .//nofile
run 'bash -c ./cre' bash -c ./cre
run 'bash -c ./crsp' bash -c ./crsp
run 'bash -c ./cr' bash -c ./cr
run 'bash -c exec ./cre' bash -c 'exec ./cre'
run 'bash -c exec ./crsp' bash -c 'exec ./crsp'
run 'bash -c exec .//x' bash -c 'exec .//x'
run 'bash -c exec .//nofile' bash -c 'exec .//nofile'
run 'bash -c exec ./d' bash -c 'exec ./d'
run 'sh -c ./cre' sh -c ./cre
run 'sh -c ./crsp' sh -c ./crsp
run 'sh -c ./d' sh -c ./d
# --- cases-exec3
typed 'exec dir then same line' 'V=kept; cd d' 'exec ../d; echo same-line $?' 'echo "st=$? pwd=$PWD v=$V"'
typed 'exec bad interp with redirect' 'V=kept; cd d' 'exec ../x 2>/dev/null; echo same-line $?'
# --- cases-exec5
typed 'exec env-miss' "printf '#!/usr/bin/env python3\nprint(1)\n' > py; chmod +x py" 'V=kept; cd d' 'exec ../py' 'echo "st=$? pwd=$PWD v=$V"'
# --- cases-exec6
typed 'exec cr' 'V=kept; cd d' 'exec ../cr' 'echo "st=$? pwd=$PWD v=$V"'
# --- cases-spell
for l in 'exec ./nofile' 'exec .//nofile' 'exec ./d/../nofile' 'exec d//nofile' 'exec /work//nofile' 'exec .//d' 'exec ./d/../d' './d' 'd/' './d/../d'; do run "bash -c $l" bash -c "$l"; done
# --- cases-nohup
run 'nohup echo hi (no tty)' sh -c 'nohup echo hi; echo "st=$?"; ls'
run 'nohup missing' sh -c 'nohup nosuch; echo "st=$?"'
run 'nohup bg' bash -c 'nohup sh -c "echo bg" > log 2>&1 & wait $!; echo "st=$?"; cat log'
run 'nohup no args' sh -c 'nohup; echo "st=$?"'
typed 'nohup at a tty' 'nohup echo hi; echo "st=$?"; cat nohup.out'
# --- cases-cd
T='; echo "st=$? PWD=$PWD OLDPWD=${OLDPWD-unset}"'
for l in 'OLDPWD=; cd -' 'OLDPWD=; cd -P -' 'OLDPWD=; cd -L -' 'unset OLDPWD; cd -' 'unset OLDPWD; cd -P -' 'unset HOME; cd' 'unset HOME; cd -P' 'HOME=; cd' 'HOME=; cd -P' 'cd -e ""' 'cd -@ ""' 'cd -e d' 'cd -P -e d' 'cd -@ d' 'cd -Pe nope' 'cd -x d'; do
  run "sh: $l" sh -c "cd d2; $l$T"
  run "bash: $l" bash -c "cd d2; $l$T"
done
# --- cases-cd2
T='; echo "st=$? PWD=$PWD OLDPWD=${OLDPWD-unset}"'
for l in 'cd -e ../d' 'cd -P -e ../d' 'cd -Pe ../d' 'cd -L -e ../d'; do run "bash: $l" bash -c "cd d2; $l$T"; done
# --- cases-which
for l in 'which --; echo "st=$?"' 'which -- tool; echo "st=$?"' 'which -x; echo "st=$?"' 'which -x tool; echo "st=$?"' 'which; echo "st=$?"' \
  'which test; echo "st=$?"' 'which [; echo "st=$?"' 'which cd; echo "st=$?"' 'which echo; echo "st=$?"' 'which ls; echo "st=$?"' \
  'PATH=/work/bin; which ls; echo "st=$?"' 'PATH=/work/bin; ls -d /work/d; echo "st=$?"' 'PATH=/work/bin; which mytest; echo "st=$?"' 'PATH=/work/bin; mytest -d /work/d; echo "st=$?"' \
  'command -v ./d; echo "st=$?"' 'command -v d/; echo "st=$?"' 'command -v /work/d; echo "st=$?"' \
  'unset PATH; command -v tool; echo "st=$?"' 'unset PATH; command -v ls; echo "st=$?"' 'unset PATH; cd bin; command -v tool; echo "st=$?"' 'unset PATH; cd bin; tool; echo "st=$?"' 'unset PATH; ls -d /work; echo "st=$?"' \
  'command -p -v ls; echo "st=$?"' 'command -p -v tool; echo "st=$?"' 'PATH=/work/bin; command -p -v ls; echo "st=$?"'; do
  run "sh: $l" sh -c "$l"
  run "bash: $l" bash -c "$l"
done
# --- cases-which2
for l in 'PATH=/work/bin; /usr/bin/which ls; echo "st=$?"' 'PATH=/work/bin; /usr/bin/which mytest; echo "st=$?"' 'PATH=/work/bin; /usr/bin/which tool; echo "st=$?"'; do
  run "sh: $l" sh -c "$l"
done
typed 'terminal link to a machine program' 'PATH=/work/bin; ls -d /work/d; echo "st=$?"' 'which ls; echo "st=$?"' 'mytest -d /work/d; echo "st=$?"'
# --- cases-which3
for l in 'PATH=/work/bin:/usr/bin:/bin; which -- tool; echo "st=$?"' 'PATH=/work/bin:/usr/bin:/bin; which -a tool; echo "st=$?"' '/usr/bin/test -d /work/d; echo "st=$?"' '/work/bin/mytest -d /work/d; echo "st=$?"' 'PATH=/work/bin; ls /work/d2; echo "st=$?"' 'PATH=/work/bin; mytest -d /work/d; echo "st=$?"' 'PATH=/work/bin:/usr/bin:/bin; which mytest; echo "st=$?"'; do
  run "sh: $l" sh -c "$l"
done
# --- cases-link
run 'typed-equivalent mycat' bash -c 'PATH=/work/bin; echo hi | mycat; echo "st=$?"'
run 'which mycat' sh -c 'PATH=/work/bin:/usr/bin:/bin; which mycat; echo "st=$?"'
