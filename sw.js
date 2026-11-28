// Service worker mínimo: só existe pra o navegador permitir instalar como app.
// Não guarda cache, então sempre carrega a versão mais nova do site.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
