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
import { App } from './app.js';

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
