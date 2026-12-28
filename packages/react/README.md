# @riftydev/react

Client components for a React 18+ app. Supply deployment, registry and storage
once. Place `RiftyFileTree`, `RiftyEditor`, `RiftyTerminal` and `RiftyPreview`
independently inside one `RiftyProvider`. Wrap it in `CapabilitiesGate` with
your own unsupported-browser UI. Use the provider’s `onEditorBusyChange` to guard
project switches and `onUnsavedDocument` to retain a draft after interruption.

See the [Vite host guide](https://github.com/rifty-labs/rifty/blob/main/docs/public/embedding.md)
and [example](https://github.com/rifty-labs/rifty/tree/main/apps/embed-example).
