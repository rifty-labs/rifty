#!/bin/sh
# pnpm 11.5.2 .bin launcher (its gate install, .bin/pn) pointed at /p/node_modules/pkg/cli.js.
basedir=$(dirname "$(echo "$0" | sed -e 's,\\,/,g')")

case `uname` in
    *CYGWIN*|*MINGW*|*MSYS*)
        if command -v cygpath > /dev/null 2>&1; then
            basedir=`cygpath -w "$basedir"`
        fi
    ;;
esac

if [ -z "$NODE_PATH" ]; then
  export NODE_PATH="/p/node_modules/.pnpm/pnpm@11.5.2/node_modules/pnpm/node_modules:/p/node_modules/.pnpm/pnpm@11.5.2/node_modules:/p/node_modules/.pnpm/node_modules"
else
  export NODE_PATH="/p/node_modules/.pnpm/pnpm@11.5.2/node_modules/pnpm/node_modules:/p/node_modules/.pnpm/pnpm@11.5.2/node_modules:/p/node_modules/.pnpm/node_modules:$NODE_PATH"
fi
if [ -x "$basedir/node" ]; then
  exec "$basedir/node"  "$basedir/../pkg/cli.js" "$@"
else
  exec node  "$basedir/../pkg/cli.js" "$@"
fi
# cmd-shim-target=/p/node_modules/.pnpm/pnpm@11.5.2/node_modules/pnpm/bin/pnpm.mjs
