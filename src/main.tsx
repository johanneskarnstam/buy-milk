import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import './i18n'; // Import i18n configuration

async function removeLegacyFoodHeroPwaCaches() {
    if (!('serviceWorker' in navigator) || !('caches' in window)) return;

    try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
            registrations
                .filter((registration) => new URL(registration.scope).pathname.includes('/foodhero'))
                .map((registration) => registration.unregister())
        );

        const cacheNames = await caches.keys();
        await Promise.all(
            cacheNames
                .filter((cacheName) => cacheName.toLowerCase().includes('foodhero'))
                .map((cacheName) => caches.delete(cacheName))
        );
    } catch (error) {
        console.warn('Kunde inte rensa gamla Buy milk/PWA-cachar:', error);
    }
}

void removeLegacyFoodHeroPwaCaches();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);