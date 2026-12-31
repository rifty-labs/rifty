/** @jest-environment jsdom */
// A page script's top-level declaration of a name jsdom 22–26's window has as a fixed accessor.
const NAMES = ['top', 'document', 'window', 'location', 'self', 'name'];
const KINDS = {
  function: (name) => `function ${name}() {}`,
  'async function': (name) => `async function ${name}() {}`,
  generator: (name) => `function* ${name}() {}`,
  var: (name) => `var ${name};`,
};

function run(code) {
  const reported = [];
  const error = jest.spyOn(console, 'error').mockImplementation((first) => {
    reported.push(String(first?.message ?? first).split('\n')[0]);
  });
  const script = document.createElement('script');
  script.textContent = `${code}\nwindow.ran = (window.ran || 0) + 1;`;
  window.ran = 0;
  try {
    document.body.append(script);
  } finally {
    script.remove();
    error.mockRestore();
  }
  return { ran: window.ran, reported };
}

test('the window has them as Node gives them', () => {
  const seen = NAMES.map((name) => {
    const own = Object.getOwnPropertyDescriptor(window, name);
    return [name, 'get' in own, own.enumerable, own.configurable].join();
  });
  expect(seen).toMatchSnapshot();
});

for (const [kind, make] of Object.entries(KINDS))
  test(`a page script declares a ${kind} of each`, () => {
    const runs = NAMES.map((name) => [name, run(make(name))]);
    expect(runs).toMatchSnapshot();
    expect(window.top).toBe(window);
    expect(typeof window.document).toBe('object');
  });
