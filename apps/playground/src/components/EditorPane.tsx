/** The editor card. Its tab strip is here, in the main chunk; Monaco and what needs it load after. */
import { lazy } from 'solid-js';
import { EditorTabs } from './EditorTabs.tsx';
import type { EditorHostProps } from './editor-host-types.ts';

const EditorHost = lazy(() =>
  import('./EditorHost.tsx').then((module) => ({ default: module.EditorHost })),
);

export function EditorPane(props: EditorHostProps) {
  return (
    <div id="rf-editor" class="rf-editorhost rf-card" tabIndex={-1}>
      <EditorTabs
        tabs={props.tabState.tabs()}
        activeId={props.tabState.activeId()}
        onSelect={props.tabState.select}
        onClose={props.tabState.close}
        previewUrl={props.preview?.()?.url}
        previewPort={props.preview?.()?.port}
        onOpenPreviewTab={props.onOpenPreviewTab}
        persistenceAtRisk={props.persistenceAtRisk?.()}
      />
      <EditorHost {...props} />
    </div>
  );
}
