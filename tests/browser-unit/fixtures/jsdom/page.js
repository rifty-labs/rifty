/** The same page for both runners: a script of the page and the test share one window. */
export function openPage(window) {
  const { document } = window;
  const script = document.createElement('script');
  script.textContent = `
    function visit() { visits += 1; return this === window; }
    var visits = 1;
    let hidden = 2;
    window.kept = [typeof hidden, 'hidden' in window, window.visits];
    document.body.dataset.ready = 'yes';
    if (visits) { function onclick() { window.clicked = true; } }
    document.body.click();
  `;
  document.body.innerHTML = '<p id="note"></p>';
  document.body.append(script);
  return {
    kept: JSON.stringify(window.kept),
    sloppyThis: window.visit(),
    visits: window.visits,
    asked: window.eval('visits'),
    ready: document.body.dataset.ready,
    clicked: window.clicked,
    named: window.eval('[typeof note, eval("var note; typeof note")].join()'),
    own: Object.keys(window).filter((name) => /^(?:visits|visit|kept|hidden)$/.test(name)),
    deletable: Object.getOwnPropertyDescriptor(window, 'visits').configurable,
    classes: [
      document.body instanceof window.HTMLElement,
      new window.Event('a') instanceof window.Event,
    ],
    names: [String(window), String(document), window.window === window, window.self === window],
  };
}
