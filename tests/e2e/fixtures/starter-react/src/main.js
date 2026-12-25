import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Counter } from './counter.js';

createRoot(document.getElementById('app')).render(createElement(Counter));
import('./label.js');
