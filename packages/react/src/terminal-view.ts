/// <reference path="./xterm-styles.d.ts" />
import type { PreviewHandle, ProjectRun } from '@riftydev/workbench';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { styles } from '#xterm-styles';

const layout = `
${styles}
:host { display: block; height: 16rem; }
.surface {
  all: initial; display: block; height: 100%; overflow: hidden;
  /* FitAddon must measure the host independently of the screen it resizes. */
  contain: size; contain-intrinsic-size: 16ch 1lh;
  visibility: inherit; pointer-events: inherit;
}
.xterm .composition-view {
  color: var(--rifty-terminal-foreground, #fff);
  background-color: var(--rifty-terminal-background, #000);
}
`;

export function mountTerminal(
  host: HTMLElement,
  run: ProjectRun<PreviewHandle>,
  output: () => string,
  fail: (error: unknown) => void,
) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = layout;
  const surface = document.createElement('div');
  surface.className = 'surface';
  root.replaceChildren(style, surface);
  const css = getComputedStyle(host);
  const background = css.getPropertyValue('--rifty-terminal-background').trim() || '#000000';
  const foreground = css.getPropertyValue('--rifty-terminal-foreground').trim() || '#ffffff';
  const term = new Terminal({
    convertEol: true,
    theme: {
      background,
      foreground,
      cursor: foreground,
      cursorAccent: background,
      selectionBackground: foreground,
      selectionForeground: background,
    },
  });
  const fit = new FitAddon();
  const observer = new ResizeObserver(() => fit.fit());
  let detach: (() => void) | undefined;
  function dispose() {
    observer.disconnect();
    detach?.();
    term.dispose();
    root.replaceChildren();
  }
  try {
    term.loadAddon(fit);
    term.open(surface);
    // Chromium also tabs into the scrollable viewport. Keep one stop per view.
    surface.querySelector('.xterm-viewport')?.setAttribute('tabindex', '-1');
    term.textarea?.setAttribute(
      'aria-description',
      'Press Escape then Tab or Shift+Tab to leave the terminal.',
    );
    let escape = false;
    term.textarea?.addEventListener('blur', () => {
      escape = false;
    });
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || event.key === 'Shift') return true;
      const leave = escape && event.key === 'Tab';
      escape = event.key === 'Escape' && !event.isComposing;
      return !leave;
    });
    fit.fit();
    const resize = () => void run.terminal.resize(term.cols, term.rows).catch(fail);
    resize();
    term.onResize(resize);
    observer.observe(surface);
    term.onData((data) => {
      if (data === '\x03') run.signal('SIGINT');
      else if (data === '\x1c') run.signal('SIGQUIT');
      else void run.terminal.write(data).catch(fail);
    });
    // TODO(backlog: distribution/react-terminal-query-replay) xterm also replies to replayed queries.
    term.write(output());
    detach = run.terminal.attach((chunk) => term.write(chunk));
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
