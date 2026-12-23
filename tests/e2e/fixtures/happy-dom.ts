/** A script that builds a page with happy-dom: `new Window()` contextifies an object that holds itself. */
export const HAPPY_DOM_LOCK = 'e2e-happy-dom';

export const HAPPY_DOM_MAIN = `const { Window } = require('happy-dom');
const window = new Window({ url: 'https://example.test/a?b=1' });
const { document } = window;
document.body.innerHTML = '<main id="m"><p class="x">one</p><p>two</p></main>';
const p = document.createElement('p');
p.textContent = 'three';
document.querySelector('#m').append(p);
let clicks = 0;
p.addEventListener('click', () => clicks++);
p.click();
console.log('paragraphs', document.querySelectorAll('p').length, 'clicks', clicks);
console.log(document.body.innerHTML);
console.log('window', window.window === window, document.defaultView === window, p instanceof window.HTMLElement);
console.log('url', window.location.href);
`;

/** Node v24.16.0's output. */
export const HAPPY_DOM_OUTPUT = `paragraphs 3 clicks 1
<main id="m"><p class="x">one</p><p>two</p><p>three</p></main>
window true true true
url https://example.test/a?b=1
`;
