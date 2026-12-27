import React from 'react';
import { offlineFailure } from './services/offlineShell';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Capacitor } from '@capacitor/core';

const container = document.getElementById('root');
const root = createRoot(container!);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// The native app bundles these assets itself. Only the browser/PWA needs an
// offline shell; never let a Service Worker intercept native OTA or BLE flows.
if (import.meta.env.PROD && !Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    }).then(registration => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'redundant' && !registration.active) offlineFailure();
      });
      window.dispatchEvent(new Event('evo-shell-registered'));
    }).catch((error: unknown) => {
      offlineFailure();
      console.warn('Offline app setup failed', error);
    });
  });
}
