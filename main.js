// CAD | AYUNTAMIENTO | Los Angeles â€” Proceso principal de Electron
//
// AquÃ­ vive todo lo que necesita permisos especiales:
//  - La ventana de la app
//  - El permiso de micrÃ³fono
//  - La tecla global de push-to-talk (funciona aunque estÃ©s dentro de ER:LC)
//  - El servidor de radio integrado (opcional, para alojar el radio)

const { app, BrowserWindow, session, ipcMain, globalShortcut, screen } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

let mainWindow = null;
let splashWindow = null; // pantalla de bienvenida con el emblema
let radioServer = null; // el servidor de radio, cuando esta PC lo aloja

// Tiempo mÃ­nimo que se muestra la pantalla de bienvenida (ms)
const SPLASH_MIN_MS = 2500;
let appStartedAt = 0;

// ---------------- Pantalla de bienvenida ----------------
function createSplash() {
  appStartedAt = Date.now();
  splashWindow = new BrowserWindow({
    width: 500,
    height: 400,
    frame: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#0b1015',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWindow.loadFile(path.join(__dirname, 'src', 'splash.html'));
  splashWindow.on('closed', () => { splashWindow = null; });
}

function closeSplashSoon() {
  const wait = Math.max(0, SPLASH_MIN_MS - (Date.now() - appStartedAt));
  setTimeout(() => {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
  }, wait);
}

// ---------------- Ventana principal ----------------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 680,
    title: 'CAD | AYUNTAMIENTO | Los Angeles',
    icon: path.join(__dirname, 'src', 'assets', 'app-icon.png'),
    backgroundColor: '#0b1015',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // El audio de la radio debe seguir funcionando con la app minimizada
      // (por ejemplo, mientras se juega ER:LC a pantalla completa).
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Cuando la interfaz termina de cargar, cerramos la pantalla de bienvenida
  mainWindow.webContents.once('did-finish-load', () => closeSplashSoon());

  // Si cierran el CAD, la radio flotante tambiÃ©n se cierra
  mainWindow.on('closed', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.close();
  });

  // Mostrar errores de la interfaz en la consola (Ãºtil para depurar)
  mainWindow.webContents.on('console-message', (...args) => {
    let level, message, line, sourceId;
    if (args[0] && typeof args[0] === 'object' && 'message' in args[0]) {
      ({ level, message, line, sourceId } = args[0]);
    } else {
      [, level, message, line, sourceId] = args;
    }
    if (level === 3 || level === 'error') {
      console.error(`[Interfaz] ${message} (${sourceId}:${line})`);
    }
  });
}

// ---------------- Permisos (micrÃ³fono) ----------------
function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(true); // Es una app local: permitimos lo que necesite (micrÃ³fono)
  });
  // Hace que los nombres de micrÃ³fonos/parlantes estÃ©n disponibles al instante
  // (enumerateDevices) sin tener que abrir primero el micrÃ³fono.
  session.defaultSession.setPermissionCheckHandler(() => true);
}

// ---------------- Push-to-talk global ----------------
// Detecta la tecla del PTT incluso cuando la app NO tiene el foco
// (por ejemplo, mientras juegas ER:LC a pantalla completa).
//
// Usa un pequeÃ±o detector en PowerShell con GetAsyncKeyState (API de Windows).
// Se usÃ³ PowerShell en lugar de librerÃ­as externas porque son firmadas por
// Microsoft y el antivirus no las bloquea (algunas librerÃ­as de teclado son
// marcadas como "software potencialmente no deseado").
function setupGlobalPTT() {
  let available = false;
  let psProc = null;
  let pttKey = 'V';
  let mode = 'hold';
  let isDown = false;
  let lastState = 'UP';

  const sendPtt = (down) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(down ? 'ptt-down' : 'ptt-up');
    }
  };

  function handleState(now) {
    if (!now || now === lastState) return;
    lastState = now;
    console.log(`[PTT] Tecla ${now === 'DOWN' ? 'pulsada (hablando)' : 'soltada (silencio)'}`);

    if (mode === 'toggle') {
      if (now === 'DOWN') {
        isDown = !isDown;
        sendPtt(isDown);
      }
    } else {
      if (now === 'DOWN') { isDown = true; sendPtt(true); }
      else { isDown = false; sendPtt(false); }
    }
  }

  function stopListener() {
    if (psProc) {
      try { psProc.kill(); } catch {}
      psProc = null;
    }
  }

  function keyToVk(key) {
    const k = String(key || '').trim();
    if (!k) return 0;
    if (/^[A-Za-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    const f = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(k);
    if (f) return 0x70 + (parseInt(f[1], 10) - 1);
    const map = {
      Space: 0x20, ' ': 0x20, Tab: 0x09, Enter: 0x0D, Escape: 0x1B, Esc: 0x1B,
      Backspace: 0x08, Delete: 0x2E, Insert: 0x2D, Home: 0x24, End: 0x23,
      PageUp: 0x21, PageDown: 0x22, ArrowLeft: 0x25, ArrowUp: 0x26,
      ArrowRight: 0x27, ArrowDown: 0x28, Shift: 0x10, Control: 0x11, Alt: 0x12,
      CapsLock: 0x14, '`': 0xC0, '-': 0xBD, '=': 0xBB, ',': 0xBC, '.': 0xBE,
      '/': 0xBF, ';': 0xBA, "'": 0xDE, '[': 0xDB, ']': 0xDD, '\\': 0xDC,
    };
    return map[k] || 0;
  }

  function startListener(key) {
    stopListener();
    const vk = keyToVk(key);
    if (!vk) {
      console.warn(`[PTT] La tecla "${key}" no se puede usar como tecla global.`);
      available = false;
      return;
    }

    const script = `
Add-Type -Namespace PTT -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);';
$vk = ${vk};
$last = $false;
while ($true) {
  $down = ([PTT.Native]::GetAsyncKeyState($vk) -band 0x8000) -ne 0;
  if ($down -ne $last) {
    if ($down) { [Console]::Out.WriteLine('DOWN') } else { [Console]::Out.WriteLine('UP') }
    [Console]::Out.Flush();
    $last = $down;
  }
  Start-Sleep -Milliseconds 40;
}
`;

    try {
      psProc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );

      let buffer = '';
      psProc.stdout.on('data', (data) => {
        buffer += data.toString();
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line === 'DOWN' || line === 'UP') handleState(line);
        }
      });

      psProc.on('error', (err) => {
        console.warn('[PTT] No se pudo iniciar el detector global:', err.message);
        psProc = null;
      });
      psProc.on('exit', () => { psProc = null; });

      available = true;
      console.log(`[PTT] Detector global activo (tecla ${key}).`);
    } catch (err) {
      console.warn('[PTT] Error al iniciar el detector global:', err.message);
      psProc = null;
      available = false;
    }
  }

  ipcMain.on('ptt-config', (_e, cfg) => {
    if (cfg && typeof cfg.key === 'string') {
      const newKey = cfg.key.toUpperCase();
      if (newKey !== pttKey) {
        pttKey = newKey;
        isDown = false;
        lastState = 'UP';
        startListener(pttKey); // reiniciar el detector con la nueva tecla
      }
    }
    if (cfg && typeof cfg.mode === 'string') mode = cfg.mode;
  });

  startListener(pttKey);

  ipcMain.handle('ptt-capable', () => available);

  app.on('will-quit', stopListener);
}

// ---------------- Servidor de radio integrado ----------------
function setupRadioServerIPC() {
  ipcMain.handle('host-start', async (_e, port) => {
    if (radioServer) return { ok: true, port: radioServer.port, already: true };
    try {
      const { createRadioServer } = require('./server/radio-server');
      radioServer = await createRadioServer(port || 8787);
      console.log(`[Radio] Servidor alojado en el puerto ${radioServer.port}`);
      return { ok: true, port: radioServer.port };
    } catch (err) {
      console.error('[Radio] No se pudo alojar:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('host-stop', () => {
    if (radioServer) {
      try { radioServer.close(); } catch {}
      radioServer = null;
    }
    return { ok: true };
  });

  ipcMain.handle('host-status', () => ({
    hosting: !!radioServer,
    port: radioServer ? radioServer.port : null,
  }));

  // IPs de la red local, para indicar a los compaÃ±eros dÃ³nde conectarse
  ipcMain.handle('get-lan-ips', () => {
    const result = [];
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (info.family === 'IPv4' && !info.internal) {
          result.push({ iface: name, ip: info.address });
        }
      }
    }
    return result;
  });
}

// ---------------- API de ER:LC (se consulta desde acÃ¡, sin CORS) ----------------
// La server-key la escribe el usuario en la pestaÃ±a ðŸŸ¢ ER:LC de la app.
function setupErlcIPC() {
  ipcMain.handle('erlc-request', async (_e, payload = {}) => {
    const { serverKey, path: apiPath, method = 'GET', body = null } = payload || {};
    if (!serverKey || typeof serverKey !== 'string') {
      return { ok: false, status: 0, error: 'Falta la server-key de ER:LC.' };
    }
    if (typeof apiPath !== 'string' || !apiPath.startsWith('/')) {
      return { ok: false, status: 0, error: 'Ruta invÃ¡lida.' };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch('https://api.erlc.gg' + apiPath, {
        method,
        headers: {
          'server-key': serverKey,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch {}
      return {
        ok: res.ok,
        status: res.status,
        data,
        retryAfter: parseInt(res.headers.get('retry-after') || '0', 10) || 0,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err && err.name === 'AbortError'
          ? 'Se agotÃ³ el tiempo de espera. Â¿TenÃ©s internet?'
          : String((err && err.message) || err),
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

// ---------------- Tecla global de pÃ¡nico ----------------
// Dispara el pÃ¡nico aunque la app estÃ© minimizada o jugando ER:LC a pantalla
// completa (registro de atajos globales de Windows).
function setupGlobalPanic() {
  let panicKey = 'F8';

  const normalizeAccelerator = (key) => {
    const map = {
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
      Escape: 'Esc', ' ': 'Space', Spacebar: 'Space', Return: 'Enter',
      Control: 'Ctrl', Command: 'Super', OS: 'Super', Meta: 'Super',
      PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
    };
    return map[key] || key;
  };

  const apply = () => {
    try { globalShortcut.unregisterAll(); } catch {}
    if (!panicKey) {
      console.log('[PÃ¡nico] Tecla global desactivada.');
      return;
    }
    const accel = normalizeAccelerator(panicKey);
    try {
      const ok = globalShortcut.register(accel, () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('panic-hotkey');
          mainWindow.flashFrame(true); // destella el Ã­cono para avisar que saliÃ³ la alerta
          mainWindow.once('focus', () => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(false);
          });
        }
      });
      if (ok) console.log(`[PÃ¡nico] Tecla global lista: ${panicKey}`);
      else console.warn(`[PÃ¡nico] No se pudo registrar la tecla ${panicKey} (Â¿la usa otro programa?).`);
    } catch (err) {
      console.warn('[PÃ¡nico] Error al registrar la tecla:', err.message);
    }
  };

  ipcMain.on('panic-config', (_e, cfg) => {
    if (cfg && typeof cfg.key === 'string') {
      panicKey = cfg.key;
      apply();
    }
  });

  apply();
}

// ---------------- Radio flotante sobre el juego (overlay) ----------------
// Es una ventanita siempre-encima que muestra el estado de la radio mientras
// jugÃ¡s ER:LC (como el overlay de Sonoran Radio). La maneja la interfaz.
let overlayWindow = null;
let lastOverlayState = null;
let overlayCollapsed = false;

const OVERLAY_W = 300;
const OVERLAY_H = 435;
const OVERLAY_MINI_W = 68;
const OVERLAY_MINI_H = 50;

function clampToWorkArea(bounds) {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    width: bounds.width,
    height: bounds.height,
    x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - bounds.width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - bounds.height)),
  };
}

function createOverlayWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = overlayCollapsed ? OVERLAY_MINI_W : OVERLAY_W;
  const height = overlayCollapsed ? OVERLAY_MINI_H : OVERLAY_H;
  overlayWindow = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - 24,
    y: workArea.y + 24,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    title: 'Radio de voz',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.loadFile(path.join(__dirname, 'src', 'overlay.html'));
  overlayWindow.webContents.once('did-finish-load', () => {
    if (lastOverlayState && overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('overlay-state', lastOverlayState);
    }
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('overlay-collapsed', { collapsed: overlayCollapsed });
    }
  });
  overlayWindow.on('closed', () => { overlayWindow = null; });
  return overlayWindow;
}

function setupOverlayIPC() {
  ipcMain.on('overlay-state', (_e, state) => {
    lastOverlayState = state || null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('overlay-state', lastOverlayState);
    }
  });

  ipcMain.handle('overlay-toggle', () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      createOverlayWindow();
      return { ok: true, visible: true };
    }
    if (overlayWindow.isVisible()) {
      overlayWindow.hide();
      return { ok: true, visible: false };
    }
    overlayWindow.showInactive();
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    return { ok: true, visible: true };
  });

  ipcMain.on('overlay-hide', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
  });

  // Flechita: guarda la radio como una pestaÃ±ita chica y la vuelve a sacar
  // (se pide el estado deseado para que nunca quede "atorada" plegada)
  ipcMain.handle('overlay-collapse', (_e, data) => {
    const want = data && typeof data.collapsed === 'boolean' ? !!data.collapsed : !overlayCollapsed;
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      overlayCollapsed = want;
      return { collapsed: overlayCollapsed };
    }
    const b = overlayWindow.getBounds();
    overlayCollapsed = want;
    if (overlayCollapsed) {
      overlayWindow.setBounds(clampToWorkArea({
        x: b.x + b.width - OVERLAY_MINI_W,
        y: b.y,
        width: OVERLAY_MINI_W,
        height: OVERLAY_MINI_H,
      }));
    } else {
      overlayWindow.setBounds(clampToWorkArea({
        x: b.x + b.width - OVERLAY_W,
        y: b.y,
        width: OVERLAY_W,
        height: OVERLAY_H,
      }));
    }
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.webContents.send('overlay-collapsed', { collapsed: overlayCollapsed });
    return { collapsed: overlayCollapsed };
  });

  // BotÃ³n de pÃ¡nico de la radio flotante: lo ejecuta el CAD (sonido + aviso a todos)
  ipcMain.on('overlay-panic', (_e, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('overlay-panic', data || {});
    }
  });
  ipcMain.on('overlay-panic-clear', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('overlay-panic-clear');
    }
  });
  ipcMain.on('overlay-channel', (_e, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('overlay-channel', data || {});
    }
  });

  ipcMain.on('overlay-volume', (_e, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('overlay-volume', data || {});
    }
  });

  ipcMain.on('overlay-open-cad', () => {
    if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); }
  });
}

// ---------------- Enlace CAD â†” bot: valores locales de esta PC ----------------
// La direcciÃ³n y la clave del bot NO van en el repositorio ni en el .exe.
// Se leen de un archivo local del usuario (link.config.json) para que, en la
// PC del propietario, el CAD se enlace solo la primera vez.
function readLinkDefaults() {
  try {
    const file = path.join(app.getPath('userData'), 'link.config.json');
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || !raw.url) return null;
    return {
      url: String(raw.url).trim().replace(/\/+$/, ''),
      key: String(raw.key || '').trim(),
    };
  } catch {
    return null;
  }
}

function setupLinkConfigIPC() {
  ipcMain.handle('link-defaults', () => readLinkDefaults());
}

// ---------------- Ciclo de vida de la app ----------------
app.whenReady().then(() => {
  setupPermissions();
  setupGlobalPTT();
  setupGlobalPanic();
  setupRadioServerIPC();
  setupErlcIPC();
  setupOverlayIPC();
  setupLinkConfigIPC();
  createSplash();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch {}
  if (radioServer) {
    try { radioServer.close(); } catch {}
  }
});

