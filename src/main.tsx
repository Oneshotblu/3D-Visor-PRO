import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initPrefs } from './platform';
import './styles.css';

// block the browser's own file opening when something is dropped outside the drop area
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
// no browser context menu in the desktop program (right button is used to pan)
window.addEventListener('contextmenu', (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});

// settings come back from their file first (they survive updates), then the interface starts
initPrefs()
  .catch(() => {})
  .finally(() =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
