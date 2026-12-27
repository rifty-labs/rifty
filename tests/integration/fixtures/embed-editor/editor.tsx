import { RiftyEditor, RiftyPreview, RiftyProvider, type UnsavedDocument } from '@riftydev/react';
import { projects } from '@riftydev/workbench';
import { type CSSProperties, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { options } from './src/options.ts';

function project(id: string, text: string | Uint8Array) {
  return projects.vite({
    id,
    viteVersion: '7.3.6',
    files: {
      '/index.html': '<h1>Ready</h1>',
      '/file.txt': text,
      '/vite.config.mjs': `import fs from 'node:fs'
export default {plugins: [{name:'writer', configureServer(server) {
  server.middlewares.use('/file-bytes', (req,res) => {
    if (req.method === 'POST') fs.writeFileSync('file.txt', 'external')
    res.end(JSON.stringify([...fs.readFileSync('file.txt')]))
  })
}}]}`,
    },
  });
}

const first = project('editor-first', '\uFEFFα\r\nβ\r\n');
const second = project('editor-second', new Uint8Array([255]));

function Host() {
  const [dark, setDark] = useState(false);
  const [form, setForm] = useState({ busy: false });
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<UnsavedDocument>();
  const [active, setActive] = useState(first);
  const [style, setStyle] = useState<CSSProperties>();
  const [shown, setShown] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setDark(!dark)}>
        Toggle theme
      </button>
      <span id="form">{form.busy ? 'Editing' : 'Idle'}</span>
      <button type="button" onClick={() => setShown(!shown)}>
        Toggle editor
      </button>
      <button type="button" onClick={() => setStyle(style ? undefined : { borderTopWidth: 7 })}>
        Toggle border override
      </button>
      <button type="button" onClick={() => setStyle(style ? undefined : { border: 'none' })}>
        Toggle border removal
      </button>
      <button type="button" onClick={() => setActive(active === first ? second : first)}>
        Switch project
      </button>
      <button type="button" onClick={() => setOpen(!open)}>
        Toggle project
      </button>
      {draft && (
        <label>
          Unsaved changes to {draft.path}
          <textarea readOnly value={draft.text} />
        </label>
      )}
      {open && (
        <RiftyProvider
          options={options}
          project={active}
          initialPath={location.search === '?manifest' ? '/package.json' : '/file.txt'}
          onEditorBusyChange={(busy) => setForm({ busy })}
          onUnsavedDocument={(draft) => {
            if (window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
              throw new Error('Unload warning missing during handoff');
            setDraft(draft);
          }}
        >
          {shown && <RiftyEditor className="code" style={style} theme={dark ? 'dark' : 'light'} />}
          <RiftyPreview title="Probe" />
        </RiftyProvider>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Host />);
