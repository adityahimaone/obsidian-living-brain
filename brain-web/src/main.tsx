import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/tokens.css';
import '@/styles/app.css';
import { extractSsrNote } from '@/lib/router';
import { App } from '@/App';

const initialSsrNote = extractSsrNote();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialSsrNote={initialSsrNote} />
  </StrictMode>,
);
