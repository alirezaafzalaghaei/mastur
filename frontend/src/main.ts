import { mount } from 'svelte';
import './core/subtleShim';
import './app.css';
import App from './App.svelte';

const target = document.getElementById('app');
if (target) {
  mount(App, { target });
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  try {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  } catch {
    // Service workers are unavailable on insecure origins.
  }
}
