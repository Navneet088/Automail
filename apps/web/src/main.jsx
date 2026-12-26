import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import App from './App.jsx';
import { queryClient } from '@/lib/query-client.js';
import { TooltipProvider } from '@/components/ui/tooltip.jsx';
import '@fontsource-variable/schibsted-grotesk/wght.css';
import '@fontsource-variable/source-sans-3/wght.css';
import './index.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <BrowserRouter>
          <App />
          <Toaster
            position="top-right"
            richColors
            closeButton
            toastOptions={{ className: 'font-sans text-sm', duration: 4200 }}
          />
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
