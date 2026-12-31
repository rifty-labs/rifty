import {
  CapabilitiesGate,
  RiftyEditor,
  RiftyFileTree,
  RiftyPreview,
  RiftyProvider,
  RiftyTerminal,
  type UnsavedDocument,
} from '@riftydev/react';
import { projects } from '@riftydev/workbench';
import { Component, type ReactNode, StrictMode, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { options } from './options.ts';
import './host.css';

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

class ProjectBoundary extends Component<
  { children: ReactNode; output?: string; onEditFiles?: () => void },
  { error?: Error }
> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert">
        <p>{this.state.error.message}</p>
        {this.props.output && <pre aria-label="Last terminal output">{this.props.output}</pre>}
        {this.props.onEditFiles && (
          <button type="button" onClick={this.props.onEditFiles}>
            Edit files
          </button>
        )}
      </div>
    );
  }
}

function ConsoleViews() {
  const [open, setOpen] = useState(true);
  const [split, setSplit] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)}>
        {open ? 'Close terminal' : 'Open terminal'}
      </button>
      <button type="button" onClick={() => setSplit(!split)}>
        {split ? 'Close split' : 'Split terminal'}
      </button>
      {(open || split) && <p>Press Escape then Tab or Shift+Tab to leave the terminal.</p>}
      {open && <RiftyTerminal className="console" style={{ marginTop: '1rem' }} />}
      {split && <RiftyTerminal className="console" aria-label="Second terminal" />}
    </div>
  );
}

function App() {
  const [drafts, setDrafts] = useState<Array<UnsavedDocument & { id: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [projectOptions, setProjectOptions] = useState(options);
  const [failureOutput, setFailureOutput] = useState('');
  const [wide, setWide] = useState(false);
  const [open, setOpen] = useState(true);
  // After a failed start, e.g. a saved package.json npm cannot read: files only, to repair it.
  const [editOnly, setEditOnly] = useState(false);
  const hasDrafts = drafts.length > 0;
  useLayoutEffect(() => {
    if (!hasDrafts) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDrafts]);
  return (
    <main className={wide ? 'workspace wide' : 'workspace'}>
      <h1>Vite project</h1>
      {drafts.map((draft) => (
        <div key={draft.id}>
          <label>
            Unsaved changes to {draft.path}
            <textarea readOnly value={draft.text} />
          </label>
          <button
            type="button"
            onClick={() => setDrafts((items) => items.filter((item) => item !== draft))}
          >
            Dismiss draft
          </button>
        </div>
      ))}
      <CapabilitiesGate
        probeBaseUrl="/rifty/"
        persistence={options.storage.persistence}
        fallback={<p>This browser or deployment cannot run the project.</p>}
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setFailureOutput('');
            setEditOnly(false);
            setOpen(!open);
          }}
        >
          {open ? 'Close project' : 'Open project'}
        </button>
        {open && (
          <ProjectBoundary
            key={editOnly ? 'files' : 'run'}
            output={failureOutput}
            onEditFiles={() => {
              setFailureOutput('');
              setEditOnly(true);
            }}
          >
            <RiftyProvider
              options={projectOptions}
              project={project}
              run={!editOnly}
              initialPath="/src/message.ts"
              onEditorBusyChange={setBusy}
              onUnsavedDocument={(draft) => {
                const recovered = { ...draft, id: crypto.randomUUID() };
                setDrafts((items) => [...items, recovered]);
              }}
              onStartupFailureOutput={setFailureOutput}
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditOnly(false);
                  setProjectOptions({ ...options });
                }}
              >
                Restart project
              </button>
              <button type="button" aria-pressed={wide} onClick={() => setWide(!wide)}>
                Wide preview
              </button>
              <ConsoleViews />
              <div className="project-source">
                <RiftyFileTree className="files" />
                <RiftyEditor className="source" />
              </div>
              <RiftyPreview
                title="Live preview"
                className="preview"
                style={wide ? { backgroundColor: '#eef', borderTopWidth: 8 } : undefined}
              />
            </RiftyProvider>
          </ProjectBoundary>
        )}
      </CapabilitiesGate>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ProjectBoundary>
      <App />
    </ProjectBoundary>
  </StrictMode>,
);
