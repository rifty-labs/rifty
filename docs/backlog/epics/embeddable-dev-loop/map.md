## Items

1. [Chromium journey](../../../../tests/integration/embed-dev-loop.mjs) — first RED against the built host, expected only for the first missing component. Remove the expectation as that component lands.
2. [distribution/react-bindings](../../distribution/react-bindings.md) — supply the provider and views as the journey exposes gaps. Keep real component checks alongside the packed proof.
3. [distribution/embed-host-vite-example](../../distribution/embed-host-vite-example.md) — build the harness in parallel for the RED, fallback and live preview. Close after the React components pass the full packed journey including teardown, with matching guide.

[distribution/workbench-controllers](../../distribution/workbench-controllers.md) supplies the existing public handles. Its observed close residual remains independent.

## Open questions

None at fit.

## Out of scope

iframe tier (`distribution/iframe-embed`, draft — hosted embed, different persona: tutorial/course-site authors), vue + `<RiftyIDE/>` + default theme (residual `distribution/framework-bindings-kit`), `create-rifty-template` (scaffolds a NEW app; this epic embeds into existing ones), TS language service in the embedded editor (residual, named in `distribution/react-bindings`).
