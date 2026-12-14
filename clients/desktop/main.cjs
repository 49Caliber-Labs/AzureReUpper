const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

let mainWindow = null;

function resolveAppHtmlPath() {
  const bundled = path.join(__dirname, 'app', 'index.html');
  if (fs.existsSync(bundled)) return bundled;
  return path.resolve(__dirname, '..', '..', 'dist', 'client', 'index.html');
}

function resolveIconPath() {
  const ext = process.platform === 'win32' ? 'icon.ico' : 'icon-512.png';
  const bundled = path.join(__dirname, 'app', ext);
  if (fs.existsSync(bundled)) return bundled;
  return path.resolve(__dirname, '..', '..', 'dist', 'client', ext);
}

function resolveHudConfigCandidates() {
  const candidates = [];
  try {
    candidates.push(path.join(app.getPath('userData'), 'hud-connection.json'));
  } catch (_) {}

  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    candidates.push(path.join(portableDir, '.hud-connection.json'));
    candidates.push(path.resolve(portableDir, '..', '..', '.hud-connection.json'));
  }

  const execDir = path.dirname(process.execPath);
  candidates.push(path.join(execDir, '.hud-connection.json'));
  candidates.push(path.resolve(execDir, '..', '..', '.hud-connection.json'));
  candidates.push(path.resolve(execDir, '..', '..', '..', '.hud-connection.json'));
  candidates.push(path.resolve(process.cwd(), '.hud-connection.json'));
  candidates.push(path.resolve(__dirname, '..', '..', '.hud-connection.json'));
  candidates.push(path.resolve(__dirname, '..', '..', '..', '..', '.hud-connection.json'));

  return [...new Set(candidates)];
}

function loadSavedHudUrl() {
  for (const cfgPath of resolveHudConfigCandidates()) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.hudUrl === 'string' && parsed.hudUrl.trim()) {
        return parsed.hudUrl.trim();
      }
    } catch (_) {}
  }
  return '';
}

function persistHudUrl(hudUrl) {
  const trimmed = String(hudUrl || '').trim();
  const payload = JSON.stringify({ hudUrl: trimmed }, null, 2) + '\n';
  try {
    const userCfgDir = app.getPath('userData');
    fs.mkdirSync(userCfgDir, { recursive: true });
    const userCfgPath = path.join(userCfgDir, 'hud-connection.json');
    if (trimmed) {
      fs.writeFileSync(userCfgPath, payload, 'utf8');
    } else if (fs.existsSync(userCfgPath)) {
      fs.unlinkSync(userCfgPath);
    }
  } catch (_) {}

  for (const cfgPath of resolveHudConfigCandidates().slice(1)) {
    if (fs.existsSync(cfgPath)) {
      try {
        if (trimmed) {
          fs.writeFileSync(cfgPath, payload, 'utf8');
        }
      } catch (_) {}
    }
  }
}

function createWindow() {
  const isCompactArg = process.argv.includes('--compact');
  mainWindow = new BrowserWindow({
    width: isCompactArg ? 470 : 1340,
    height: isCompactArg ? 680 : 900,
    minWidth: 380,
    minHeight: 520,
    backgroundColor: '#020617',
    title: 'AzureReUpper — Tactical FinOps Control Deck',
    icon: resolveIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const hudArg = process.argv.find((a) => a.startsWith('--hud-url='));
  const query = {};
  if (hudArg) {
    query.endpoint = hudArg.slice('--hud-url='.length);
  } else {
    const savedHudUrl = loadSavedHudUrl();
    if (savedHudUrl) {
      query.endpoint = savedHudUrl;
    }
  }

  mainWindow.loadFile(resolveAppHtmlPath(), { query });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}

ipcMain.handle('azurereupper:toggle-always-on-top', () => {
  if (!mainWindow) return false;
  const next = !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next, 'floating');
  return next;
});

ipcMain.handle('azurereupper:set-compact-bounds', (_event, compact) => {
  if (!mainWindow) return;
  if (compact) {
    mainWindow.setSize(470, 680, true);
  } else {
    mainWindow.setSize(1340, 900, true);
  }
});

ipcMain.handle('azurereupper:save-hud-connection', (_event, hudUrl) => {
  persistHudUrl(hudUrl);
  return { ok: true };
});

ipcMain.handle('azurereupper:http-request', async (_event, opts) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(opts.url, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body,
      signal: controller.signal,
    });
    const text = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      text,
    };
  } finally {
    clearTimeout(timer);
  }
});

function setupMenu() {
  const template = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'Deck',
      submenu: [
        {
          label: 'Configure Control Plane Endpoint...',
          accelerator: 'CmdOrCtrl+K',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript('openConnectionModal()');
            }
          },
        },
        {
          label: 'Toggle Compact Floating HUD',
          accelerator: 'CmdOrCtrl+H',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript('toggleCompactHud()');
            }
          },
        },
        {
          label: 'Toggle Pin Always on Top',
          accelerator: 'CmdOrCtrl+T',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript('toggleAlwaysOnTop()');
            }
          },
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  setupMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
