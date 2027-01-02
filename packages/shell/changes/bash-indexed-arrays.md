### Added

- Use Bash indexed arrays at the terminal, in `bash -c` and in bash files: `a=(…)`, `a+=(…)`, `a[i]=x`, sparse and negative indexes, `${a[i]}`, `${a[@]}`, `${a[*]}`, `${#a[@]}`, `${!a[@]}`, slices, arithmetic on elements, `unset 'a[i]'` and `[[ -v a[i] ]]`. `declare`, `local a=(…)`, `read -a` and associative arrays are still refused by name.
