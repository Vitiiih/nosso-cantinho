// Nosso Cantinho — versão de computador.
// A janela carrega o site publicado, então o app recebe as atualizações sozinho.
const { app, BrowserWindow, session, desktopCapturer, ipcMain, shell, Menu } = require('electron');
const path = require('path');

const APP_URL = 'https://vitiiih.github.io/nosso-cantinho/';
const ORIGIN = 'https://vitiiih.github.io';
const fromApp = url => typeof url === 'string' && url.startsWith(APP_URL);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 820, minHeight: 520,
    backgroundColor: '#313338', title: 'Nosso Cantinho',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    // barra de título escura, desenhada pelo próprio app (os botões de janela ficam por conta do Windows)
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1e1f22', symbolColor: '#b5bac1', height: 32 },
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.loadURL(APP_URL);

  // links externos abrem no navegador normal
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!fromApp(url) && !url.startsWith('file:')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });

  // sem internet: mostra uma tela e tenta de novo
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (isMain && code !== -3 && fromApp(url)) win.loadFile(path.join(__dirname, 'offline.html'));
  });
}

// ----- seletor de tela (o Electron não tem o do Chrome) -----
function pickSource(list) {
  return new Promise(resolve => {
    const p = new BrowserWindow({
      parent: win, modal: true, width: 820, height: 600, resizable: false,
      minimizable: false, maximizable: false, backgroundColor: '#313338',
      title: 'Escolha o que transmitir', autoHideMenuBar: true, icon: path.join(__dirname, 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'picker-preload.js'), contextIsolation: true, sandbox: true },
    });
    let done = false;
    const finish = v => {
      if (done) return; done = true;
      ipcMain.removeHandler('picker:get');
      ipcMain.removeAllListeners('picker:choose');
      if (!p.isDestroyed()) p.close();
      resolve(v);
    };
    ipcMain.handle('picker:get', e => (e.sender === p.webContents ? list : []));
    ipcMain.on('picker:choose', (e, v) => {
      if (e.sender !== p.webContents) return;
      finish(v && typeof v.id === 'string' ? { id: v.id, audio: !!v.audio } : null);
    });
    p.on('closed', () => finish(null));
    p.loadFile(path.join(__dirname, 'picker.html'));
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const ses = session.defaultSession;

  // fileSystem: salvar arquivos recebidos direto no disco (arquivos gigantes sem ocupar memória)
  const allowed = ['media', 'display-capture', 'notifications', 'clipboard-sanitized-write', 'fullscreen', 'fileSystem'];
  ses.setPermissionRequestHandler((_wc, perm, cb, details) => {
    cb(allowed.includes(perm) && String(details.requestingUrl || '').startsWith(ORIGIN));
  });
  ses.setPermissionCheckHandler((_wc, perm, origin) => allowed.includes(perm) && String(origin || '').startsWith(ORIGIN));

  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!String(request.securityOrigin || '').startsWith(ORIGIN)) return callback(null);
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
      const list = sources
        .filter(s => !(s.id.startsWith('window') && s.name === 'Nosso Cantinho'))
        .map(s => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen'), thumb: s.thumbnail.toDataURL() }));
      const choice = await pickSource(list);
      if (!choice) return callback(null);
      const src = sources.find(s => s.id === choice.id);
      if (!src) return callback(null);
      // 'loopback' = som do PC. Como o site pede restrictOwnAudio, o Electron tira o som do próprio app (sem eco).
      callback(choice.audio && request.audioRequested ? { video: src, audio: 'loopback' } : { video: src });
    } catch {
      callback(null);
    }
  });

  ipcMain.on('retry', () => { if (win) win.loadURL(APP_URL); });
  createWindow();
});

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.on('window-all-closed', () => app.quit());
