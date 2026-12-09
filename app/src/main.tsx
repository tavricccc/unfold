import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './fonts/fonts.css';
import './styles.css';
import App from './App';
import { remoteMode } from './api';
import { RemoteGate } from './components/RemoteGate';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{remoteMode ? <RemoteGate><App /></RemoteGate> : <App />}</StrictMode>,
);

// On a device using a host over remote access, Unfold installs as an app and opens offline.
if (remoteMode && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker not registered', e));
}
