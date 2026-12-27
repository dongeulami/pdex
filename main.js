// pdex — main process
const { app, BrowserWindow, ipcMain, dialog, Menu, nativeTheme, shell, protocol, net, utilityProcess } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const os = require('os');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
// Mica needs Windows 11 22H2 (build 22621) or later
const winMica = isWin && Number(String(os.release()).split('.')[2] || 0) >= 22621;
// window corner radius, so the floating sidebar can be drawn concentric with the window
const darwinMajor = isMac ? Number(String(os.release()).split('.')[0]) : 0;
const winBuild = isWin ? Number(String(os.release()).split('.')[2] || 0) : 0;
const windowRadius = isMac ? (darwinMajor >= 25 ? 19 : 10) : isWin ? (winBuild >= 22000 ? 8 : 0) : 8;
const windows = new Set();

// keep using the settings folder from when the app was called "PDF Studio" (saved signatures, tool styles)
try {
  const legacy = path.join(app.getPath('appData'), 'PDF Studio');
  const current = path.join(app.getPath('appData'), 'pdex');
  if (fs.existsSync(legacy) && !fs.existsSync(current)) app.setPath('userData', legacy);
} catch {}

// Serve the UI from a private, secure scheme so ES modules, workers and
// pdf.js resource loading behave like on a normal web origin.
protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);
function registerAppProtocol() {
  const root = path.normalize(__dirname);
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const p = path.normalize(path.join(root, decodeURIComponent(u.pathname)));
    if (!p.startsWith(root)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(p).toString()).then((r) => {
      // cross-origin isolation: lets the OCR engine use several CPU cores (SharedArrayBuffer)
      const headers = new Headers(r.headers);
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
    });
  });
}
let pendingOpen = [];   // files requested before app ready (macOS open-file)

function winOptions() {
  const base = {
    width: 1280, height: 860, minWidth: 900, minHeight: 560,
    icon: path.join(__dirname, 'src', 'assets', 'icon-256.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  };
  if (isMac) {
    Object.assign(base, {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 20 },
      vibrancy: 'under-window',
      visualEffectState: 'followWindow',
      backgroundColor: '#00000000',
      transparent: false,
    });
  } else if (isWin) {
    Object.assign(base, {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1c1c1e', height: 52 },
    });
    if (winMica) Object.assign(base, { backgroundMaterial: 'mica', backgroundColor: '#00000000' });
    else base.backgroundColor = nativeTheme.shouldUseDarkColors ? '#1b1b1f' : '#e8e9ee';
  } else {
    base.backgroundColor = nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#eceef2';
  }
  return base;
}

function createWindow(filePath) {
  const win = new BrowserWindow(winOptions());
  windows.add(win);
  win.__dirty = false;
  win.__filePath = filePath || null;
  const vibrant = isMac || winMica ? 1 : 0;
  win.loadURL(`app://pdfstudio/src/index.html?platform=${process.platform}&vibrant=${vibrant}&winr=${windowRadius}`);
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => {
    if (filePath) sendOpen(win, filePath);
  });
  win.on('close', (e) => {
    if (win.__dirty && !win.__forceClose) {
      e.preventDefault();
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['저장', '저장 안 함', '취소'],
        defaultId: 0, cancelId: 2,
        message: '변경 사항을 저장하시겠습니까?',
        detail: '저장하지 않으면 변경 사항이 사라집니다.',
      });
      if (r === 0) win.webContents.send('menu', 'save-and-close');
      else if (r === 1) { win.__forceClose = true; win.close(); }
    }
  });
  win.on('closed', () => windows.delete(win));
  // Keep links inside PDFs from navigating the app window
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app:')) { e.preventDefault(); if (/^https?:|^mailto:/.test(url)) shell.openExternal(url); }
  });
  if (isWin) {
    nativeTheme.on('updated', () => {
      try { win.setTitleBarOverlay({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ffffff' : '#1c1c1e', height: 52 }); } catch {}
    });
  }
  return win;
}

function sendOpen(win, filePath) {
  try {
    const data = fs.readFileSync(filePath);
    win.__filePath = filePath;
    win.setRepresentedFilename?.(filePath);
    win.setTitle(path.basename(filePath));
    app.addRecentDocument(filePath);
    win.webContents.send('open-file', { path: filePath, name: path.basename(filePath), data });
  } catch (err) {
    dialog.showErrorBox('파일을 열 수 없습니다', String(err.message || err));
  }
}

function openPath(filePath, targetWin) {
  // Reuse an empty window if possible
  const win = targetWin && !targetWin.__filePath ? targetWin
    : [...windows].find((w) => !w.__filePath && !w.isDestroyed());
  if (win) { sendOpen(win, filePath); win.focus(); }
  else createWindow(filePath);
}

async function showOpenDialog(win) {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (!r.canceled) r.filePaths.forEach((p, i) => openPath(p, i === 0 ? win : null));
}

// ---------- IPC ----------
// ---- OCR engine: one utility process per window, started on demand
const ocrHosts = new Map();   // webContents id -> { child, ready }
function stopOcr(id) { const h = ocrHosts.get(id); if (h) { ocrHosts.delete(id); h.child.kill(); } }
ipcMain.handle('ocr:start', (e) => {
  const wc = e.sender, id = wc.id;
  if (ocrHosts.has(id)) return ocrHosts.get(id).ready;
  const child = utilityProcess.fork(path.join(__dirname, 'src', 'ocr-native.mjs'), [], { serviceName: 'pdex OCR', stdio: 'ignore' });
  const host = { child };
  host.ready = new Promise((resolve) => {
    const timer = setTimeout(() => { stopOcr(id); resolve(false); }, 20000);
    child.on('message', (m) => {
      if (m.ready) { clearTimeout(timer); resolve(true); } else if (m.failed) { clearTimeout(timer); console.warn('native OCR unavailable:', m.failed); stopOcr(id); resolve(false); } else if (!wc.isDestroyed()) wc.send('ocr:message', m);
    });
    child.on('exit', () => {
      clearTimeout(timer); resolve(false);
      if (ocrHosts.get(id) === host) { ocrHosts.delete(id); for (const j of host.jobs || []) if (!wc.isDestroyed()) wc.send('ocr:message', { id: j, error: '문자 인식 엔진이 중단되었습니다' }); }
    });
  });
  host.jobs = new Set();
  ocrHosts.set(id, host);
  wc.once('destroyed', () => stopOcr(id));
  return host.ready;
});
ipcMain.on('ocr:run', (e, job) => {
  const h = ocrHosts.get(e.sender.id);
  if (!h) { e.sender.send('ocr:message', { id: job.id, error: '문자 인식 엔진이 실행되지 않았습니다' }); return; }
  h.jobs.add(job.id); h.child.postMessage(job);
});
ipcMain.on('ocr:stop', (e) => stopOcr(e.sender.id));

ipcMain.handle('dialog:open', (e) => showOpenDialog(BrowserWindow.fromWebContents(e.sender)));

ipcMain.handle('dialog:pick-pdf', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled) return [];
  return r.filePaths.map((p) => ({ path: p, name: path.basename(p), data: fs.readFileSync(p) }));
});

ipcMain.handle('dialog:pick-image', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }] });
  if (r.canceled) return null;
  const p = r.filePaths[0];
  return { name: path.basename(p), data: fs.readFileSync(p), type: /\.png$/i.test(p) ? 'png' : 'jpg' };
});

ipcMain.handle('file:save', async (e, { data, filePath, saveAs, suggestedName }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  let target = filePath;
  if (saveAs || !target) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: target || suggestedName || '문서.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled) return null;
    target = r.filePath;
    if (!/\.pdf$/i.test(target)) target += '.pdf';
  }
  // atomic write: write temp then rename
  const tmp = target + '.pdex-tmp';
  fs.writeFileSync(tmp, Buffer.from(data));
  fs.renameSync(tmp, target);
  if (win) {
    win.__filePath = target;
    win.setRepresentedFilename?.(target);
    win.setTitle(path.basename(target));
  }
  app.addRecentDocument(target);
  return { path: target, name: path.basename(target) };
});

ipcMain.handle('file:export', async (e, { data, suggestedName }) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showSaveDialog(win, { defaultPath: suggestedName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, Buffer.from(data));
  return { path: r.filePath };
});

ipcMain.handle('file:read', (e, p) => ({ path: p, name: path.basename(p), data: fs.readFileSync(p) }));

ipcMain.on('state:dirty', (e, dirty) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  win.__dirty = !!dirty;
  win.setDocumentEdited?.(!!dirty);
});

ipcMain.on('window:force-close', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win) { win.__forceClose = true; win.close(); }
});

ipcMain.on('window:new', () => createWindow());
ipcMain.on('window:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
ipcMain.on('window:fullscreen', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.setFullScreen(!w.isFullScreen()); });
ipcMain.on('window:open-path', (e, p) => { if (p && fs.existsSync(p)) createWindow(p); });
ipcMain.on('window:toggle-maximize', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  win.isMaximized() ? win.unmaximize() : win.maximize();
});

ipcMain.handle('app:user', () => {
  try { return os.userInfo().username; } catch { return 'User'; }
});

// A Korean-capable system font, used to draw text-box appearances inside the PDF.
// TrueType outlines are preferred because they subset cleanly.
ipcMain.handle('font:korean', () => {
  const candidates = isMac ? [
    ['/System/Library/Fonts/AppleSDGothicNeo.ttc', 'AppleSDGothicNeo-Regular'],
    ['/System/Library/Fonts/Supplemental/AppleGothic.ttf'],
    ['/Library/Fonts/NanumGothic.ttf'],
  ] : isWin ? [
    [path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'malgun.ttf')],
    [path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'gulim.ttc'), 'Gulim'],
    [path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts', 'NanumGothic.ttf')],
  ] : [
    ['/usr/share/fonts/truetype/nanum/NanumGothic.ttf'],
    ['/usr/share/fonts/truetype/nanum/NanumBarunGothic.ttf'],
    [path.join(os.homedir(), '.fonts', 'NanumGothic.ttf')],
    [path.join(os.homedir(), '.local', 'share', 'fonts', 'NanumGothic.ttf')],
  ];
  for (const [p, psName] of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const data = fs.readFileSync(p);
      if (!hasTrueTypeOutlines(data)) continue; // CFF fonts do not subset reliably
      return { data, psName: psName || null, path: p };
    } catch {}
  }
  return null;
});

// Reads the sfnt table directory (of the first face in a .ttc) and checks for 'glyf'
function hasTrueTypeOutlines(buf) {
  try {
    let off = 0;
    if (buf.toString('latin1', 0, 4) === 'ttcf') off = buf.readUInt32BE(12);
    const numTables = buf.readUInt16BE(off + 4);
    for (let i = 0; i < numTables; i++) {
      const tag = buf.toString('latin1', off + 12 + i * 16, off + 16 + i * 16);
      if (tag === 'glyf') return true;
    }
  } catch {}
  return false;
}

// ---------- Menu ----------
function sendMenu(cmd) {
  const win = BrowserWindow.getFocusedWindow();
  if (win) win.webContents.send('menu', cmd);
}

function buildMenu() {
  const item = (label, accelerator, cmd) => ({ label, accelerator, click: () => sendMenu(cmd) });
  const template = [
    ...(isMac ? [{ role: 'appMenu', label: 'pdex' }] : []),
    {
      label: '파일',
      submenu: [
        { label: '새 윈도우', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { label: '열기', accelerator: 'CmdOrCtrl+O', click: () => showOpenDialog(BrowserWindow.getFocusedWindow()) },
        { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] },
        { type: 'separator' },
        item('저장', 'CmdOrCtrl+S', 'save'),
        item('다른 이름으로 저장', 'CmdOrCtrl+Shift+S', 'save-as'),
        item('호환 모드로 저장', 'CmdOrCtrl+Alt+Shift+S', 'save-compat'),
        item('선택한 페이지 내보내기', 'CmdOrCtrl+E', 'export-selected'),
        { type: 'separator' },
        item('인쇄', 'CmdOrCtrl+P', 'print'),
        { type: 'separator' },
        isMac ? { role: 'close', label: '닫기' } : { role: 'quit', label: '종료' },
      ].filter((x) => !(x.role === 'recentDocuments' && !isMac)),
    },
    {
      label: '편집',
      submenu: [
        item('실행 취소', 'CmdOrCtrl+Z', 'undo'),
        item('실행 복귀', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', 'redo'),
        { type: 'separator' },
        { role: 'cut', label: '오려두기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '전체 선택' },
        { type: 'separator' },
        item('찾기…', 'CmdOrCtrl+F', 'find'),
      ],
    },
    {
      label: '보기',
      submenu: [
        item('사이드바 보기/숨기기', 'CmdOrCtrl+Alt+S', 'toggle-sidebar'),
        item('문서 정보', 'CmdOrCtrl+I', 'doc-info'),
        { type: 'separator' },
        item('확대', 'CmdOrCtrl+=', 'zoom-in'),
        item('축소', 'CmdOrCtrl+-', 'zoom-out'),
        item('실제 크기', 'CmdOrCtrl+0', 'zoom-actual'),
        item('폭에 맞추기', 'CmdOrCtrl+9', 'zoom-fit'),
        item('페이지에 맞추기', 'CmdOrCtrl+8', 'zoom-page'),
        { type: 'separator' },
        item('한 쪽 보기', undefined, 'view-single'),
        item('두 쪽 보기', undefined, 'view-double'),
        item('두 쪽 보기 (표지 따로)', undefined, 'view-cover'),
        item('오른쪽에서 왼쪽으로 넘기기', undefined, 'view-rtl'),
        { type: 'separator' },
        item('연속 스크롤', undefined, 'scroll-continuous'),
        item('페이지 분할', undefined, 'scroll-paged'),
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools', label: '개발자 도구' }]),
      ],
    },
    {
      label: '도구',
      submenu: [
        item('텍스트 선택', 'CmdOrCtrl+1', 'tool:select'),
        item('형광펜', 'CmdOrCtrl+Shift+H', 'tool:highlight'),
        item('펜', 'CmdOrCtrl+Shift+P', 'tool:ink'),
        item('텍스트 상자', 'CmdOrCtrl+Shift+T', 'tool:text'),
        item('메모', 'CmdOrCtrl+Shift+N', 'tool:note'),
        item('서명', 'CmdOrCtrl+Shift+G', 'tool:signature'),
        { type: 'separator' },
        item('왼쪽으로 회전', 'CmdOrCtrl+L', 'rotate-left'),
        item('오른쪽으로 회전', 'CmdOrCtrl+R', 'rotate-right'),
        item('PDF 파일 삽입', 'CmdOrCtrl+Shift+I', 'insert-pdf'),
        item('빈 페이지 삽입', 'CmdOrCtrl+Shift+B', 'insert-blank'),
        item('선택한 페이지 삭제', 'CmdOrCtrl+Backspace', 'delete-pages'),
        { type: 'separator' },
        item('문자 인식 (OCR) — 전체 문서', 'CmdOrCtrl+Shift+O', 'ocr-all'),
        item('문자 인식 (OCR) — 현재 페이지', undefined, 'ocr-current'),
      ],
    },
    { role: 'windowMenu', label: '윈도우' },
  ];
  // Windows/Linux windows have no menu bar (the toolbar replaces it); shortcuts are handled in the page
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate(template) : null);
}

// ---------- App lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (e, argv) => {
    const files = argv.slice(1).filter((a) => /\.pdf$/i.test(a) && fs.existsSync(a));
    if (files.length) files.forEach((f) => openPath(f));
    else { const w = [...windows][0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } }
  });

  app.on('open-file', (e, p) => {
    e.preventDefault();
    if (app.isReady()) openPath(p); else pendingOpen.push(p);
  });

  app.whenReady().then(() => {
    registerAppProtocol();
    buildMenu();
    const argFiles = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => /\.pdf$/i.test(a) && fs.existsSync(a));
    const files = [...pendingOpen, ...argFiles];
    if (files.length) files.forEach((f) => createWindow(f));
    else createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
}
