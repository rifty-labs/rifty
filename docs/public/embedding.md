# Embed a Vite development loop in React

[Example app](../../apps/embed-example/src/main.tsx) · [Vite config](../../apps/embed-example/vite.config.ts) · [Trust model](trust-model.md)

Verified on Vite with React 18 in Chromium. Other bundlers untested.
Place files, editor, terminal and preview independently under one provider.

## Get started

To try the components now, [run the repository example](#run-the-repository-example).
The packed Chromium test installs the SDK, Workbench and React bindings from
local tarballs without publishing them.

Once matching releases are available on npm, install the same set in your app.

```sh
npm install @riftydev/sdk @riftydev/workbench @riftydev/react
```

## Serve the runtime

In an existing React 18+ app install matching releases of
`@riftydev/workbench` and `@riftydev/react`. The SDK is optional for this view.
`@riftydev/react` is not on npm yet: until it is, run the repository example below.
Use a dedicated HTTPS origin or localhost for cooperative code. Guest content
runs on the host origin. Keep sensitive app data off that origin.

1. Place [copy-assets.mjs](../../apps/embed-example/copy-assets.mjs) beside
   `vite.config.ts` in the app root. Run `node copy-assets.mjs` before
   `vite build` or `vite`. It copies the complete Workbench asset directory
   to `build/public/rifty/` and its service worker to `build/public/sw.js`.
   Reserve `rifty/` and `sw.js` for generated assets. The script replaces
   both staged paths on every run. Copy only these two outputs when
   populating a custom `publicDir`.

   The example sets `publicDir` to `build/public`. In an app with an existing
   public directory, copy to that directory instead. Serve JS and
   WASM with their proper MIME types. The workers and the files they read on first use have fixed
   names, and a file that must be revalidated costs a request at every start of a program: serve the
   directory under a path with the release (`/rifty/<version>/`) and give it
   `Cache-Control: public, max-age=31536000, immutable`. Under a stable path revalidate the fixed names.
   QuickJS and the lazy runtime assets load beside their workers. SQLite is
   optional via `deployment.wasm: { sqlite: '/rifty/sql-wasm.wasm' }`.
2. Use `build.target: 'es2022'` and
   `optimizeDeps.esbuildOptions.target: 'es2022'`. Serve the host with
   `Cross-Origin-Opener-Policy: same-origin` and
   `Cross-Origin-Embedder-Policy: credentialless`. Apply these on the deployed
   site too. Check popup flows and cross-origin resources on this route.
   COOP can sever opener references and credentialless strips credentials
   from cross-origin no-CORS requests.
3. Reserve `/sw.js`, scope `/`, and `/preview/<port>/`. A root worker can
   replace another registration in that scope. To coexist, put the app,
   worker and preview prefix under their own path
   ([scoped preview](../../packages/workbench/README.md#scoped-preview)).
4. Provide a [registry proxy](hosting-netlify.md) at `/npm-registry/` for
   metadata and tarballs. The example forwards that path to the registry
   origin in `RIFTY_REGISTRY_TARGET` during dev and preview. Set the variable
   in the server environment. Use your own proxy in production. A mirror
   names its tarballs by its own address. When its registry is at the root of
   its origin (Verdaccio), set `packageAcquisition.registryOrigin` to that
   origin: the tarballs go through the proxy too. The example sets it from the
   variable when the dev server starts or `vite build` runs; for `vite preview`
   set the variable at the build as well. When the registry is under a path
   (Artifactory `/artifactory/api/npm/<repo>/`, Nexus `/repository/<repo>/`),
   the page asks for the tarballs directly and the mirror must send CORS
   headers. Without them, forward the proxy to the origin's root, set
   `registryOrigin` and name the registry's whole address as `registry=` in the
   project's `.npmrc` ([compat](compat/http.md)). Optional
   [Eddy](hosting-eddy.md) goes directly under `packageAcquisition.eddy`
   with `resolverUrl`, optional `bundleBaseUrl` and `presetPins`.

## Mount in the host

The [host entry](../../apps/embed-example/src/main.tsx) adds an error boundary,
draft recovery, close controls and a second terminal to this layout.
Import the [host CSS](../../apps/embed-example/src/host.css) into your app or supply your own.
Keep the inputs stable across renders. Put them at module scope on the client
or memoize them. A new options or project object replaces the session.
Your layout inside the provider stays mounted while the project opens or changes.

```tsx
import { CapabilitiesGate, RiftyEditor, RiftyFileTree, RiftyPreview, RiftyProvider, RiftyTerminal } from '@riftydev/react';
import { projects, type WorkbenchOptions } from '@riftydev/workbench';

const options: WorkbenchOptions = {
  deployment: {
    workers: {
      owner: '/rifty/owner-worker.js',
      kernel: '/rifty/kernel-worker.js',
      node: '/rifty/node-worker.js',
      devServer: '/rifty/dev-server-worker.js',
    },
    serviceWorker: { url: '/sw.js', scope: '/' },
    previewProbeTimeoutMs: 30_000,
  },
  packageAcquisition: { installOnRun: true, registryUrl: new URL('/npm-registry/', location.origin).href },
  storage: { persistence: 'required', namespace: 'embed-example' },
};
const project = projects.vite({
  id: 'embed-vite',
  viteVersion: '7.3.6',
  files: {
    '/vite.config.js': 'export default { clearScreen: false };',
    '/index.html': '<div id="app"></div><script type="module" src="/src/main.ts"></script>',
    '/src/main.ts': `import { message } from './message.ts'
const render = value => { document.querySelector('#app').textContent = value }
render(message)
if (import.meta.hot) import.meta.hot.accept('./message.ts', module => render(module.message))
`,
    '/src/message.ts': 'export const message = "Hello from rifty";\n',
  },
});

export function Workspace() {
  return (
    <main className="workspace">
      <CapabilitiesGate probeBaseUrl="/rifty/" persistence={options.storage.persistence}
        fallback={<p>This browser or deployment cannot run the project.</p>}>
        <RiftyProvider options={options} project={project} initialPath="/src/message.ts">
          <RiftyTerminal className="console" style={{ marginTop: '1rem' }} />
          <div className="project-source">
            <RiftyFileTree className="files" />
            <RiftyEditor className="source" />
          </div>
          <RiftyPreview title="Live preview" className="preview" />
        </RiftyProvider>
      </CapabilitiesGate>
    </main>
  );
}
```

Use a client-only entry with SSR disabled. The [active support probes](sandbox-support.md)
mount children only on a supported COI verdict. A non-isolated page, failed
probe or inconclusive report gets your fallback. Use a same-origin directory
ending in `/` for `probeBaseUrl`. A rejected support check, including invalid
configuration, reaches the gate's React error boundary. The example also
wraps the provider for open, install and run failures. Only
one Workbench can be open across tabs on an origin. Unmounting closes the
project and releases the claim. A following mount waits for cleanup. React
cannot await unmount, so close failures go to the console.

For a failed startup, the optional provider callback `onStartupFailureOutput`
receives the last 2,048 characters of available terminal output, even if
the view is closed. Treat it as private, untrusted guest text. The example
displays it alongside the error and clears it on close. Keep it out of logs
and exception reports. Errors still reach the host boundary.

A saved file can fail every start, e.g. a `package.json` npm cannot read.
`run={false}` opens the same project for files only: the tree and editor
work, no dev server starts, terminals and the preview render nothing. Opening
may still install packages, so a slow registry can delay or fail it. The
example offers it from the error as Edit files; Restart project runs again.

Storage above requires persistent project storage in OPFS. Choose
`{ persistence: 'ephemeral' }` for a disposable project. Use a new project id
for different initial files in the same persistent namespace.

With a registry, set `packageAcquisition.installOnRun: true` to see a cold
install scroll in the terminal. Otherwise Workbench normally installs before
the project opens. A trusted saved tree starts Vite directly. The guest's
`clearScreen: false` keeps npm's last lines visible alongside Vite's URL.

Place one or more terminals anywhere inside the provider. Each lazy-loads
xterm into a shadow root. No CSS import or xterm worker is needed. Set the
height via class or style (default 16rem), and set the inherited colors
`--rifty-terminal-background` and `--rifty-terminal-foreground` before mount.
Give additional views distinct `aria-label` values.

For a split panel, give the parent a definite height and set
`style={{ height: '100%' }}` on the terminal. It fills the available width.
If the layout sizes the panel from its contents, the terminal contributes
16ch of width and one line for an unresolved percentage height. Use
`min-inline-size: 0` on a flex or grid panel that must shrink below 16ch.

Each view shows the same running command. The last resized view sets the
process dimensions. The preview command receives xterm input through a pipe,
without TTY echo. Ctrl+C and Ctrl+\\ signal the run, so interrupting Vite also
ends the preview. Tab goes to the guest. Press Escape then Tab or Shift+Tab
to leave the terminal. The guest still receives Escape.

Unmounting a view leaves the others and the run live. Remounts replay recent
output. Above one million characters the provider keeps the last 500,000
and prepends an omission marker. The marker can scroll out of xterm's
1,000-line scrollback. Guests that send terminal queries can receive
[extra stdin replies](../backlog/distribution/react-terminal-query-replay.md)
from split views and replay.

Repeated mounts with xterm 5.5.0 leave one [window resize listener per
opened view](../backlog/terminal/xterm-resize-listener-after-dispose.md)
until page unload, even after closing the project. For frequent layout
changes, keep the view mounted and resize its container.

The iframe appears after Workbench verifies the service-worker route.
Style it via `className` or `style`. Inherited `--rifty-preview-border` and
`--rifty-preview-background` override class rules. Inline `style` takes
precedence. Avoid mixing conflicting shorthand and longhand styles across
renders. For example, removing `border` can clear an unchanged `borderTopWidth`
in React. The package adds no global CSS.

## Project files

`RiftyFileTree` shows the Workbench source snapshot. It omits excluded
directories such as `node_modules` and lists symlinks without following them.
Style the tree with `className` or `style`. Inherited `--rifty-files-color`
overrides a class color. Inline `style` takes precedence. Switching projects
clears the previous tree and any pending confirmation.

Select a file to open it in Monaco. **New file** takes a project-relative
name such as `note.txt` or `src/note.txt` in an existing directory. Press
Enter to create it. **Rename** takes a new name in the same directory.
**Delete** requires confirmation. Existing targets and changed source
versions cause conflicts. Select a changed file again to refresh it.
With Monaco mounted, rename and delete wait for the file read and editor
load. You can rename or delete binary files and files with mixed line
endings even when Monaco cannot edit them. Hiding the tree during a file
operation preserves the resulting selection and any error on return.
Manifest changes can wait for an active install. The tree shows
**Updating files…** while a change is pending.
While editing or saving you can still expand folders. Save or discard
before switching files or changing the tree.

## Edit a project file

Set `initialPath` to an absolute project path or omit it to start without a selection.
Place one `RiftyEditor` anywhere beneath it. Style its section with
`className`, `style`, `--rifty-editor-height` and `--rifty-editor-border`.
Monaco loads on demand in a shadow root with its own styles and theme.
Monaco measures characters using temporary spans under `document.body`.
Scope rules like `span { display: block }` to your components. Page-wide
rules can distort the editor gutter and push text out of view.
Set `theme="dark"` or `theme="light"` (default). Switching themes keeps the draft.
Tab indents and Shift+Tab outdents. Press Escape then Tab or Shift+Tab to
leave the editor. Shift+Tab from Discard changes reaches Save.
Serve Vite’s emitted JS chunks alongside the app. Plain text editing needs
no separate Monaco worker, CDN, global configuration or language service.

Save commits the version opened by the editor. The [example](../../apps/embed-example/src/main.tsx)
accepts Vite HMR for `/src/message.ts`. Edits made while saving remain dirty.
Guest writes do not refresh the open document. “Saved” means no local edits
are pending. To refresh a clean editor in this example, choose Restart project
to reopen the persisted files. Hiding and showing the editor keeps its version.
A conflict leaves your text in place. Copy it before choosing Discard changes,
which reloads the current project file. Invalid UTF-8 and line endings Monaco
would normalize on open report an error. If a file has no line breaks,
Enter inserts LF on every platform.

Hiding the editor retains its draft in the provider. Pass
`onEditorBusyChange={setBusy}` to the provider and disable close, restart and switch
controls while busy. Save or discard edits, or wait for the current file
operation to finish, to unlock them. For forced teardown
or run failure, supply `onUnsavedDocument` to receive `{ path, text }` after
any active save settles. Without this callback, forced teardown logs a warning
and loses the draft. The editor requests an unload warning while dirty.

After handoff the host owns each draft. Keep recovery UI outside the provider.
The example holds drafts in memory and requests an unload warning until the
last dismissal. Leaving the page still loses them. Store drafts in the host
if they must survive a reload.

## Run the repository example

From the repository root with dependencies installed, set
`RIFTY_REGISTRY_TARGET` in your shell to the origin of the npm registry
that serves package metadata and tarballs. Both Vite dev and preview
proxy `/npm-registry/` to this origin.

Build the workspace packages and start the dev server.

```sh
pnpm --filter @riftydev/react... build
pnpm --filter @riftydev/embed-example dev
```

To preview the production build, keep the same registry target and replace
the dev command with these two commands.

```sh
pnpm --filter @riftydev/embed-example build
pnpm --filter @riftydev/embed-example preview
```

For a self-contained Chromium check, run
`node tests/integration/workbench-packed-consumer.mjs --embed-only`.
It installs local tarballs outside the workspace and serves its own registry
fixture. You can leave `RIFTY_REGISTRY_TARGET` unset for this check.
