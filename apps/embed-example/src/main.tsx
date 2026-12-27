import { CapabilitiesGate, RiftyPreview, RiftyProvider, RiftyTerminal } from '@riftydev/react';
import { type WorkbenchOptions, projects } from '@riftydev/workbench';
import { Component, type ReactNode, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './host.css';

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
  packageAcquisition: {
    installOnRun: true,
    registryUrl: new URL('/npm-registry/', location.origin).href,
  },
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

class ProjectBoundary extends Component<
  { children: ReactNode; output?: string },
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
      {open && <RiftyTerminal className="console" style={{ marginTop: '1rem' }} />}
      {split && <RiftyTerminal className="console" aria-label="Second terminal" />}
    </div>
  );
}

function App() {
  const [projectOptions, setProjectOptions] = useState(options);
  const [failureOutput, setFailureOutput] = useState('');
  const [wide, setWide] = useState(false);
  const [open, setOpen] = useState(true);
  return (
    <main className={wide ? 'workspace wide' : 'workspace'}>
      <h1>Vite project</h1>
      <CapabilitiesGate
        probeBaseUrl="/rifty/"
        persistence={options.storage.persistence}
        fallback={<p>This browser or deployment cannot run the project.</p>}
      >
        <button
          type="button"
          onClick={() => {
            setFailureOutput('');
            setOpen(!open);
          }}
        >
          {open ? 'Close project' : 'Open project'}
        </button>
        {open && (
          <ProjectBoundary output={failureOutput}>
            <RiftyProvider
              options={projectOptions}
              project={project}
              onStartupFailureOutput={setFailureOutput}
            >
              <button type="button" onClick={() => setProjectOptions({ ...options })}>
                Restart project
              </button>
              <button type="button" aria-pressed={wide} onClick={() => setWide(!wide)}>
                Wide preview
              </button>
              <ConsoleViews />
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
