### Changed

- The matching of `.gitignore` and `.git/info/exclude` rules is rewritten from observed behaviour and checked against `git check-ignore`. Answers are the same; large trees and long rule files are matched several times faster.
