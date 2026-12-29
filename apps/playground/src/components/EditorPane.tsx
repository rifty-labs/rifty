/** The editor card. Its tab strip is here, in the main chunk; Monaco and what needs it load after. */
import { type JSX, lazy } from 'solid-js';
import { EditorTabs } from './EditorTabs.tsx';
import type { EditorHostProps } from './editor-host-types.ts';

const EditorHost = lazy(() =>
  import('./EditorHost.tsx').then((module) => ({ default: module.EditorHost })),
);

export function EditorPane(props: EditorHostProps & { actions?: JSX.Element }) {
  return (
    <div class="rf-editorhost rf-card">
      <EditorTabs
        tabs={props.tabState.tabs()}
        activeId={props.tabState.activeId()}
        onSelect={props.tabState.select}
        onClose={props.tabState.close}
        actions={props.actions}
        previewUrl={props.previewUrl?.()}
        onOpenPreviewTab={props.onOpenPreviewTab}
        persistenceAtRisk={props.persistenceAtRisk?.()}
      />
      <EditorHost {...props} />
    </div>
  );
}
