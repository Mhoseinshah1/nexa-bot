import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/account.css';
import './styles/support-sheets.css';
import './styles/approved-palettes.css';
import './styles/approved-shell.css';
import './styles/approved-payments.css';
import './styles/appearance.css';
import { BrowserDownload } from './screens/browser-download.js';
import { App } from './app.js';

const browserDownload = window.location.pathname === '/miniapp/connection-download';
const ticket = browserDownload ? window.location.hash.slice(1) : '';
if (browserDownload) window.history.replaceState(null, '', window.location.pathname);
const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>{browserDownload ? <BrowserDownload ticket={ticket} /> : <App />}</StrictMode>,
  );
}
