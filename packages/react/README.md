# @riftydev/react

Client components for a React 18+ app. Supply deployment, registry and storage
once. The provider owns a Workbench and one preview project. Place the Monaco
editor, terminal and preview independently. Supply your own unsupported-browser
UI. Use the provider’s `onEditorBusyChange` to guard project switches and
`onUnsavedDocument` to retain a draft after an interrupted session.

See the [Vite host guide](https://github.com/rifty-labs/rifty/blob/main/docs/public/embedding.md)
and [example](https://github.com/rifty-labs/rifty/tree/main/apps/embed-example).
