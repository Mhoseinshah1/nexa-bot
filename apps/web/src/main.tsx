// Must stay the first import: it captures the address fragment (a one-time link's token)
// before any other module can rewrite the history entry.
import './initial-fragment';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { Root } from './root';
import { createQueryClient } from './query-client';
import { openDeviceAppearance } from './appearance/store';
import { isResellerPath } from './reseller/route';
import { initTheme } from './theme';
import './styles.css';

// Before the first paint, so an operator who chose light does not see a dark
// frame first. The attribute is always written, including for `system`, which
// is what lets the stylesheet define each token exactly once per theme.
// The reseller panel has the theme alone; palettes are the Web Admin's.
if (isResellerPath(window.location.pathname)) initTheme();
else openDeviceAppearance();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element.');

const queryClient = createQueryClient();

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>
  </StrictMode>,
);
