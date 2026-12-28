import { EditorScopedLayoutService } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneLayoutService.js';
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js';
import { IConfigurationService } from 'monaco-editor/esm/vs/platform/configuration/common/configuration.js';
import { SyncDescriptor } from 'monaco-editor/esm/vs/platform/instantiation/common/descriptors.js';
export { create } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneEditor.js';

// Monaco initializes services once, before it knows the first editor. Give them
// a private root that follows the view instead of falling back to document.body.
export const layoutRoot = document.createElement('div');
layoutRoot.style.height = '100%';
StandaloneServices.initialize({
  layoutService: new SyncDescriptor(EditorScopedLayoutService, [layoutRoot]),
});
// Standalone lacks the workbench default that follows prefers-reduced-motion.
await StandaloneServices.get(IConfigurationService).updateValue('workbench.reduceMotion', 'auto');
