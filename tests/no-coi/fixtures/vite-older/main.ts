import './style.css';

enum Order {
  First = 1,
  Last = 2,
}
const app: HTMLElement | null = document.querySelector('#app');
if (app) app.textContent = `${Order.Last} ${import.meta.env.MODE} ${__BUILT__}`;
