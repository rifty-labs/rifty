import { text } from './text.js';
const show = (t) => {
  document.querySelector('#app').textContent = t;
};
show(text);
if (import.meta.hot) {
  import.meta.hot.accept('./text.js', (m) => show(m.text));
  import.meta.hot.on('told', (answer) => {
    document.querySelector('#told').textContent = answer;
  });
  import.meta.hot.send('ask', 'hello');
}
