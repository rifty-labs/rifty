- **Fixed:** a dependency snapshot applied with other isolation than it was made with keeps what npm nested in `esbuild`: beside
  another `esbuild-wasm` of the project's, `esbuild` lost its own and ran the project's version.
