import { createRoot } from 'react-dom/client';
import MobileApp from './MobileApp';
import './mobile.css';

// niente menu del tasto lungo e niente trascinamento di file sul visualizzatore
window.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<MobileApp />);
