import { create as createEditor } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneEditor.js';
import { EditorScopedLayoutService } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneLayoutService.js';
import { SyncDescriptor } from 'monaco-editor/esm/vs/platform/instantiation/common/descriptors.js';

// Monaco initializes services once, before it knows the first editor. Give them
// a private root that follows the view instead of falling back to document.body.
export const layoutRoot = document.createElement('div');
layoutRoot.style.height = '100%';
const services = { layoutService: new SyncDescriptor(EditorScopedLayoutService, [layoutRoot]) };

export function create(node, options) {
  return createEditor(node, options, services);
}
