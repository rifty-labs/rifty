import { renderToString } from 'solid-js/web';
import { describe, expect, it } from 'vitest';
import { ProjectsTab } from './ProjectsTab.tsx';

const baseProps = {
  projects: [{ id: 'p1', name: 'node-api', starter: 'node', editedAt: '4m ago' }],
  scratch: { starter: 'react', dirty: true, editedAt: 'edited just now' },
  activeId: 'scratch' as const,
  ownerBlocked: false,
  storage: 'opfs' as const,
  menuFor: null as string | null,
  glyphFor: () => ({ text: 'N', color: '#9BD060', label: 'Node API', port: 3000 }),
  onPick: () => {},
  onSwitch: () => {},
  onSave: () => {},
  onMenu: () => {},
  onMenuAction: () => {},
  onNewFromStarter: () => {},
  onResetSandbox: () => {},
};

describe('ProjectsTab', () => {
  it('shows the scratch banner with the dirty dot + Save-as-project when a scratch exists', () => {
    const html = renderToString(() => ProjectsTab(baseProps));
    expect(html).toContain('Node API scratch');
    expect(html).toContain('Save as project');
    expect(html).toContain('rf-pcard');
    expect(html).toContain('node-api');
  });

  it('renders the row menu with Export-archive DISABLED + a "soon" pill (M13)', () => {
    const html = renderToString(() => ProjectsTab({ ...baseProps, menuFor: 'p1' }));
    expect(html).toContain('Export archive');
    expect(html).toContain('soon');
    expect(html).toContain('data-disabled="true"');
    expect(html).toContain('rf-rowmenu rf-projects__rowmenu');
  });

  it('offers to return to an already active project without switching to it again', () => {
    const html = renderToString(() => ProjectsTab({ ...baseProps, activeId: 'p1', menuFor: 'p1' }));
    expect(html).not.toContain('Switch to project');
    expect(html).toContain('Return to editor');
  });

  it('hides the scratch banner when there is no scratch', () => {
    const html = renderToString(() => ProjectsTab({ ...baseProps, scratch: null }));
    expect(html).not.toContain('Node API scratch');
  });

  it('offers a switch to an inactive scratch before it can be saved', () => {
    const html = renderToString(() => ProjectsTab({ ...baseProps, activeId: 'p1' }));
    expect(html).toContain('Node API scratch');
    expect(html).toContain('Switch to');
    expect(html).not.toContain('Save as project');
  });
  it('shows a readable local edit time and keeps the exact catalog timestamp', () => {
    const editedAt = '2026-12-29T11:00:03.180Z';
    const html = renderToString(() =>
      ProjectsTab({
        ...baseProps,
        projects: [{ id: 'p2', name: 'Example', starter: 'node', editedAt }],
      }),
    );
    expect(html).toContain(`datetime="${editedAt}"`);
    expect(html).toContain(
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(editedAt),
      ),
    );
    expect(renderToString(() => ProjectsTab(baseProps))).toContain('4m ago');
  });

  it('offers a hard browser sandbox reset from the Projects list', () => {
    const html = renderToString(() => ProjectsTab(baseProps));
    expect(html).toContain('data-action="reset-browser-sandbox"');
    expect(html).toContain('Reset sandbox');
  });

  it('concurrent-same-key fault: blocks direct owner switches while keeping navigation available', () => {
    const html = renderToString(() =>
      ProjectsTab({ ...baseProps, menuFor: 'p1', ownerBlocked: true }),
    );
    expect(html).toMatch(/class="rf-pcard"[^>]*tabindex="-1"[^>]*data-switch-disabled="true"/);
    expect(html).not.toMatch(/class="rf-pcard"[^>]*aria-disabled/);
    expect(html).toMatch(/class="rf-rowmenu__item"[^>]*disabled[^>]*>.*Switch to project/s);
    expect(html).toMatch(/data-action="reset-browser-sandbox"(?![^>]*disabled)/);
    expect(html).toContain('New from starter');
  });
});
