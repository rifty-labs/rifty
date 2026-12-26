### Fixed

- The counted lines of `commit`, `diff` and `changedFiles` are git's: those the patch shows, not the fewest. After an `npm install` that changed a `package-lock.json` in many places `git commit` said `907 insertions(+), 1 deletion(-)`, git `4708 insertions(+), 3802 deletions(-)`.
