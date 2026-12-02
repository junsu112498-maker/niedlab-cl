const { app, BrowserWindow, ipcMain, shell, screen, Tray, Menu, nativeImage, dialog, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

const dataFile = () => path.join(app.getPath('userData'), 'data.json');
const backupFile = () => path.join(app.getPath('userData'), 'data.backup.json');
const winStateFile = () => path.join(app.getPath('userData'), 'win.json');
const stickyStateFile = () => path.join(app.getPath('userData'), 'sticky-win.json');

let mainWindow = null;
let stickyWindow = null;
let tray = null;
let isQuitting = false;

// ---- 창 위치/크기 저장 & 복원 (모니터 변경/연결해제 시에도 안전하게) ----
function loadWinState() {
  try {
    return JSON.parse(fs.readFileSync(winStateFile(), 'utf-8'));
  } catch (e) {
    return null;
  }
}

function saveWinState(win) {
  try {
    if (!win || win.isDestroyed()) return;
    const bounds = win.getBounds();
    fs.mkdirSync(path.dirname(winStateFile()), { recursive: true });
    fs.writeFileSync(winStateFile(), JSON.stringify(bounds), 'utf-8');
  } catch (e) { /* 저장 실패는 무시 */ }
}

// 창이 모든 디스플레이 작업영역 밖으로 완전히 벗어났으면(모니터 연결 해제 등)
// 가장 가까운 디스플레이 안으로 되돌린다. -> "창 이동 후 화면 밖으로 사라짐" 방지
function clampToVisibleArea(bounds) {
  const displays = screen.getAllDisplays();
  const fits = displays.some(d => {
    const a = d.workArea;
    return bounds.x < a.x + a.width && bounds.x + bounds.width > a.x &&
           bounds.y < a.y + a.height && bounds.y + bounds.height > a.y;
  });
  if (fits) return bounds;
  const primary = screen.getPrimaryDisplay().workArea;
  return {
    x: primary.x + Math.round((primary.width - bounds.width) / 2),
    y: primary.y + Math.round((primary.height - bounds.height) / 2),
    width: bounds.width,
    height: bounds.height
  };
}

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(dataFile(), 'utf-8'));
  } catch (e) {
    // 원본이 깨졌으면 백업 시도
    try {
      return JSON.parse(fs.readFileSync(backupFile(), 'utf-8'));
    } catch (e2) {
      return { projects: [], schedules: [], memos: [] };
    }
  }
}

function saveData(data) {
  const file = dataFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 저장 전 기존 파일을 백업으로 밀어둠
  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, backupFile());
  } catch (e) { /* 백업 실패는 무시 */ }
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8');
  return true;
}

ipcMain.handle('data:load', () => loadData());
ipcMain.handle('data:save', (e, data) => {
  const ok = saveData(data);
  // 다른 창(메인 ↔ 스티커 메모)에 "파일이 바뀌었어요" 알림
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && w.webContents !== e.sender) w.webContents.send('data:changed');
  }
  return ok;
});
ipcMain.handle('data:backupPreCloud', () => {
  try {
    const dst = path.join(path.dirname(dataFile()), 'data.pre-cloud.json');
    if (fs.existsSync(dataFile())) fs.copyFileSync(dataFile(), dst);
    return true;
  } catch (e) { return false; }
});
ipcMain.handle('data:openFolder', () => {
  const file = dataFile();
  if (!fs.existsSync(file)) saveData({ projects: [], schedules: [], memos: [] });
  shell.showItemInFolder(file);
});

// ---- 항상 위(always on top) ----
ipcMain.handle('win:setAlwaysOnTop', (_e, flag) => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    mainWindow.setAlwaysOnTop(!!flag, 'floating');
    return mainWindow.isAlwaysOnTop();
  } catch (e) {
    return false;
  }
});
ipcMain.handle('win:getAlwaysOnTop', () => {
  try {
    return !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop());
  } catch (e) {
    return false;
  }
});

// ---- 창 컨트롤 (프레임리스라 직접 구현) ----
ipcMain.handle('win:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});
ipcMain.handle('win:toggleMaximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('win:close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});
ipcMain.handle('win:isMaximized', () => {
  return !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized());
});

// ---- 캘린더 PDF 내보내기 ----
ipcMain.handle('calendar:exportPDF', async (_e, suggestedName) => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '창을 찾을 수 없어요.' };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '캘린더 PDF로 내보내기',
      defaultPath: suggestedName || 'PROJECT_LOG_캘린더.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    // 네이티브 다이얼로그가 닫힌 뒤 frame:false 창이 포커스를 못 돌려받는 경우가 있어 명시적으로 복구
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    const pdfBuffer = await mainWindow.webContents.printToPDF({
      landscape: true,
      printBackground: true,
      pageSize: 'A4',
      margins: { marginType: 'none' }
    });
    fs.writeFileSync(result.filePath, pdfBuffer);
    shell.showItemInFolder(result.filePath);
    return { ok: true, path: result.filePath };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});


// ---- 엑셀 가져오기: 파일 선택 후 모든 시트를 2차원 배열로 읽어서 화면으로 전달 ----
ipcMain.handle('excel:pick', async () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '창을 찾을 수 없어요.' };
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Excel', extensions: ['xlsx', 'xlsm', 'xls'] }]
    });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    const XLSX = require('xlsx');
    const wb = XLSX.read(fs.readFileSync(result.filePaths[0]), { type: 'buffer' });
    const sheets = wb.SheetNames.map(name => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, raw: true, blankrows: true })
    }));
    return { ok: true, file: path.basename(result.filePaths[0]), sheets };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});


// ================= 도트 사무실 (독립 창) =================
// 화면 그리기는 office.html 이 하고, 접속 현황·서버 동기화는 메인 창(index.html)이 맡음.
// 두 창은 여기서 메시지만 전달함: 메인 → (office:push) → 사무실 창 / 사무실 창 → (office:action) → 메인
const officeStateFile = () => path.join(app.getPath('userData'), 'office-win.json');
let officeWindow = null;
function readOfficePrefs() { try { return JSON.parse(fs.readFileSync(officeStateFile(), 'utf-8')) || {}; } catch (e) { return {}; } }
function writeOfficePrefs(patch) {
  try { fs.mkdirSync(path.dirname(officeStateFile()), { recursive: true }); fs.writeFileSync(officeStateFile(), JSON.stringify(Object.assign(readOfficePrefs(), patch)), 'utf-8'); } catch (e) { /* 저장 실패는 무시 */ }
}
function createOfficeWindow() {
  const pr = readOfficePrefs();
  const bounds = pr.bounds ? clampToVisibleArea(pr.bounds) : null;
  const primary = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    width: bounds?.width || 860, height: bounds?.height || 620,
    x: bounds?.x ?? (primary.x + primary.width - 880), y: bounds?.y ?? (primary.y + primary.height - 640),
    minWidth: 460, minHeight: 360,
    frame: false, alwaysOnTop: pr.onTop !== false, skipTaskbar: true, backgroundColor: '#1b1d2a',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  officeWindow = win;
  if (typeof pr.opacity === 'number') win.setOpacity(Math.min(1, Math.max(0.3, pr.opacity)));
  let t = null;
  const saveBounds = () => { clearTimeout(t); t = setTimeout(() => { if (!win.isDestroyed()) writeOfficePrefs({ bounds: win.getBounds() }); }, 300); };
  win.on('move', saveBounds); win.on('resize', saveBounds);
  win.on('closed', () => {
    officeWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('office:closed');
  });
  win.loadFile(path.join(__dirname, 'office.html'));
  return win;
}
ipcMain.handle('office:toggle', () => {
  if (officeWindow && !officeWindow.isDestroyed()) { officeWindow.close(); return false; }
  createOfficeWindow(); return true;
});
ipcMain.handle('office:isOpen', () => !!(officeWindow && !officeWindow.isDestroyed()));
ipcMain.handle('office:close', () => { if (officeWindow && !officeWindow.isDestroyed()) officeWindow.close(); });
ipcMain.handle('office:getPrefs', () => { const p = readOfficePrefs(); return { opacity: typeof p.opacity === 'number' ? p.opacity : 1, onTop: p.onTop !== false }; });
ipcMain.handle('office:setOpacity', (_e, v) => {
  v = Math.min(1, Math.max(0.3, Number(v) || 1));
  if (officeWindow && !officeWindow.isDestroyed()) officeWindow.setOpacity(v);
  writeOfficePrefs({ opacity: v }); return v;
});
ipcMain.handle('office:setOnTop', (_e, flag) => {
  if (officeWindow && !officeWindow.isDestroyed()) officeWindow.setAlwaysOnTop(!!flag, 'floating');
  writeOfficePrefs({ onTop: !!flag }); return !!flag;
});
ipcMain.on('office:push', (_e, st) => { if (officeWindow && !officeWindow.isDestroyed()) officeWindow.webContents.send('office:state', st); });
ipcMain.on('office:action', (_e, a) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('office:action', a); });


// ================= 자동 업데이트 (화면 + 기능 파일 전체) =================
// 서버(GitHub Pages 등)의 update.json 버전이 더 높으면 index.html / sticky.html / main.js / preload.js 등을
// 내려받아 userData/ui 에 저장하고, bootstrap.js 가 다음 실행부터 그걸 사용함.
// (Electron 자체나 새 npm 패키지가 필요한 변경은 앱 묶음을 새로 배포해야 함)
// 주소는 update-config.json 에 적음 (이 파일은 업데이트로 덮어써지지 않음). 비어 있으면 자동 업데이트 꺼짐.
const UPDATE_BASE_URL = process.env.PLOG_UPDATE_URL || '';
const APP_DIR = process.env.PLOG_APP_DIR || __dirname; // 설치된(원본) 앱 폴더
const uiDir = () => path.join(app.getPath('userData'), 'ui');
const readText = (f) => { try { return fs.readFileSync(f, 'utf-8').trim(); } catch (e) { return null; } };
function cmpVer(a, b) { // a>b 이면 양수
  const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
function updateInfoText() {
  let bundled = '?';
  try { bundled = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf-8')).version; } catch (e) {}
  return `설치된 앱 버전: ${bundled}\n내려받은 화면 버전: ${readText(path.join(uiDir(), 'version.txt')) || '없음'}\n실행 중인 파일: ${__dirname === APP_DIR ? '설치된 원본' : '내려받은 새 버전'}\n제외된 버전: ${readText(path.join(app.getPath('userData'), 'ui-bad.txt')) || '없음'}\n서버 주소: ${UPDATE_BASE_URL || '(비어 있음)'}\n\n마지막 확인 결과: ${lastUpdateMsg}`;
}
function currentVersion() {
  let bundled = '0';
  try { bundled = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf-8')).version; } catch (e) {}
  const cached = readText(path.join(uiDir(), 'version.txt'));
  return cmpVer(cached, bundled) > 0 ? cached : bundled;
}
function httpGet(url, redirects = 3) { // Buffer 반환
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume(); resolve(httpGet(new URL(res.headers.location, url).toString(), redirects - 1)); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
let updating = false;
let lastUpdateMsg = '아직 확인 전';
async function checkForUpdate() {
  if (!UPDATE_BASE_URL) { lastUpdateMsg = '업데이트 주소(update-config.json)가 비어 있어요'; return false; }
  if (updating) return false;
  updating = true;
  const stage = path.join(app.getPath('userData'), 'ui.new');
  try {
    const man = JSON.parse((await httpGet(UPDATE_BASE_URL + 'update.json?t=' + Date.now())).toString('utf-8'));
    if (!man || !man.version || !Array.isArray(man.files) || !man.files.includes('main.js') || !man.files.includes('index.html')) { lastUpdateMsg = 'update.json 형식이 올바르지 않아요'; return false; }
    if (cmpVer(man.version, currentVersion()) <= 0) { lastUpdateMsg = `최신 버전이에요 (서버 ${man.version})`; return false; }
    if (readText(path.join(app.getPath('userData'), 'ui-bad.txt')) === man.version) { lastUpdateMsg = `서버 버전 ${man.version}은 전에 실행에 실패해서 건너뛰었어요. 더 높은 버전으로 올려주세요`; return false; } // 전에 실행 실패한 버전
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    for (const name of man.files) {
      if (!/^[\w.\-]+$/.test(name)) throw new Error('bad file name ' + name);
      const buf = await httpGet(UPDATE_BASE_URL + name + '?t=' + Date.now());
      if (!buf.length) throw new Error('empty ' + name);
      const text = /\.(js|html)$/.test(name) ? buf.toString('utf-8') : null;
      if (name.endsWith('.js')) new (require('vm').Script)(text, { filename: name }); // 문법 검사
      if (name === 'index.html' && (!/<\/html>\s*$/i.test(text) || text.length < 5000)) throw new Error('index.html invalid');
      fs.writeFileSync(path.join(stage, name), buf);
    }
    // 목록에 없는 기본 파일(아이콘 등)은 원본에서 채움
    for (const f of ['logo.png', 'icon.png', 'tray-icon.png', 'package.json']) {
      if (!fs.existsSync(path.join(stage, f)) && fs.existsSync(path.join(APP_DIR, f))) fs.copyFileSync(path.join(APP_DIR, f), path.join(stage, f));
    }
    fs.mkdirSync(uiDir(), { recursive: true });
    for (const name of fs.readdirSync(stage)) fs.copyFileSync(path.join(stage, name), path.join(uiDir(), name));
    fs.writeFileSync(path.join(uiDir(), 'version.txt'), man.version); // 마지막에 기록 = 완료 표시
    lastUpdateMsg = `새 버전 ${man.version}을 받았어요. 다시 시작하면 적용돼요`;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:ready');
    return true;
  } catch (e) {
    lastUpdateMsg = '업데이트 확인 실패: ' + (e && e.message || e);
    return false; // 인터넷 안 되거나 파일 이상 → 조용히 무시, 현재 버전 계속 사용
  } finally {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) {}
    updating = false;
  }
}
function relaunchApp() {
  // app.exit() 는 will-quit 를 거치지 않아서 '시작 중' 표시(.booting)가 남고, 다음 실행 때 '비정상 종료'로 오인해
  // 방금 받은 새 버전을 버리게 됨 → 직접 지우고 재시작. 잠금도 풀어야 새로 뜨는 앱이 바로 시작됨.
  try { fs.unlinkSync(path.join(uiDir(), '.booting')); } catch (e) {}
  try { app.releaseSingleInstanceLock(); } catch (e) {}
  app.relaunch();
  app.exit(0);
}
ipcMain.handle('app:relaunch', () => relaunchApp());

// ---- 프로젝트 폴더 선택 / 탐색기로 열기 ----
ipcMain.handle('folder:pick', async () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  } catch (e) {
    return null;
  }
});
ipcMain.handle('folder:open', async (_e, folderPath) => {
  try {
    if (!folderPath) return '경로가 비어있어요.';
    const errMsg = await shell.openPath(folderPath);
    return errMsg || null; // 성공 시 빈 문자열, 실패 시 에러 메시지를 반환하는 Electron API 규약
  } catch (e) {
    return String(e && e.message || e);
  }
});

// ---- 스티커 메모 창 (작은 항상위 위젯, 메인 창과 같은 데이터 공유) ----
let stickyCollapsed = false;
let stickyExpandedHeight = null;
const STICKY_COLLAPSED_H = 44;

function createStickyWindow() {
  const saved = (() => {
    try { return JSON.parse(fs.readFileSync(stickyStateFile(), 'utf-8')); } catch (e) { return null; }
  })();
  const bounds = saved ? clampToVisibleArea(saved) : null;
  const primary = screen.getPrimaryDisplay().workArea;

  const win = new BrowserWindow({
    width: bounds?.width || 320,
    height: bounds?.height || 560,
    x: bounds?.x ?? (primary.x + primary.width - 340),
    y: bounds?.y ?? (primary.y + 40),
    minWidth: 280,
    minHeight: 420,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#FAFAF8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  stickyWindow = win;
  stickyCollapsed = false;
  stickyExpandedHeight = null;

  let saveTimer = null;
  const onMoveOrResize = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || stickyCollapsed) return; // 접혀있는 동안엔 그 높이를 저장하지 않음
      try {
        fs.mkdirSync(path.dirname(stickyStateFile()), { recursive: true });
        fs.writeFileSync(stickyStateFile(), JSON.stringify(win.getBounds()), 'utf-8');
      } catch (e) { /* 저장 실패는 무시 */ }
    }, 300);
  };
  win.on('move', onMoveOrResize);
  win.on('resize', onMoveOrResize);
  win.on('closed', () => { stickyWindow = null; });

  win.loadFile(path.join(__dirname, 'sticky.html'));
  return win;
}

ipcMain.handle('sticky:toggle', () => {
  if (stickyWindow && !stickyWindow.isDestroyed()) {
    stickyWindow.close();
    return false;
  }
  createStickyWindow();
  return true;
});
ipcMain.handle('sticky:isOpen', () => !!(stickyWindow && !stickyWindow.isDestroyed()));

ipcMain.handle('sticky:toggleCollapse', () => {
  if (!stickyWindow || stickyWindow.isDestroyed()) return null;
  const cur = stickyWindow.getBounds();
  if (!stickyCollapsed) {
    stickyExpandedHeight = cur.height;
    stickyWindow.setMinimumSize(280, STICKY_COLLAPSED_H);
    stickyWindow.setBounds({ x: cur.x, y: cur.y, width: cur.width, height: STICKY_COLLAPSED_H });
    stickyWindow.setResizable(false);
    stickyCollapsed = true;
  } else {
    stickyWindow.setMinimumSize(280, 420);
    stickyWindow.setResizable(true);
    stickyWindow.setBounds({ x: cur.x, y: cur.y, width: cur.width, height: stickyExpandedHeight || 560 });
    stickyCollapsed = false;
  }
  return stickyCollapsed;
});

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// 설치된 앱(exe)에서만: 처음 한 번 '윈도우 시작 시 자동 실행'을 켜 둠. 이후 트레이 메뉴에서 끄고 켤 수 있음.
// 자동 실행으로 켜질 땐 창을 띄우지 않고 트레이로만 상주(--hidden).
function setupAutoStart() {
  try {
    if (!app.isPackaged) return;
    const flag = path.join(app.getPath('userData'), 'autostart-init');
    if (!fs.existsSync(flag)) {
      app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
      fs.mkdirSync(path.dirname(flag), { recursive: true });
      fs.writeFileSync(flag, '1');
    }
  } catch (e) {}
}
ipcMain.handle('notify:show', (_e, title, body) => {
  try {
    if (!Notification.isSupported()) return false;
    const n = new Notification({ title: String(title || ''), body: String(body || ''), silent: false });
    n.on('click', () => showMainWindow());
    n.show();
    return true;
  } catch (e) { return false; }
});

function createTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, 'tray-icon.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('PROJECT LOG');

  const showWindow = showMainWindow;

  const contextMenu = Menu.buildFromTemplate([
    { label: '열기', click: showWindow },
    {
      label: 'Windows 시작 시 자동 실행',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      enabled: app.isPackaged,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] })
    },
    {
      label: '업데이트 확인 / 정보',
      click: async () => {
        await checkForUpdate();
        const r = await dialog.showMessageBox({ type: 'info', title: '업데이트', message: '업데이트 상태', detail: updateInfoText(), buttons: lastUpdateMsg.startsWith('새 버전') ? ['지금 다시 시작', '나중에'] : ['확인'] });
        if (lastUpdateMsg.startsWith('새 버전') && r.response === 0) relaunchApp();
      }
    },
    { type: 'separator' },
    {
      label: '종료',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('click', showWindow); // 좌클릭으로도 바로 열리게
}

function createWindow() {
  const saved = loadWinState();
  const bounds = saved ? clampToVisibleArea(saved) : null;

  const win = new BrowserWindow({
    width: bounds?.width || 1280,
    height: bounds?.height || 840,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#FFFFFF',
    show: !process.argv.includes('--hidden'), // 윈도우 시작 시 자동 실행이면 트레이로만 시작
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow = win;

  // 메뉴바를 숨겨놔서 기본 단축키가 안 먹을 수 있어 명시적으로 등록
  win.webContents.on('before-input-event', (_event, input) => {
    const isDevToolsKey = input.key === 'F12' ||
      (input.control && input.shift && input.key.toLowerCase() === 'i');
    if (isDevToolsKey) win.webContents.toggleDevTools();
  });

  // 창을 옮기거나 크기를 바꿀 때 상태를 디바운스로 저장.
  // + 멀티모니터 연결 해제 등으로 창이 화면 밖으로 완전히 나가면 강제로 되돌림.
  let saveTimer = null;
  const onMoveOrResize = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const bounds = win.getBounds();
      const clamped = clampToVisibleArea(bounds);
      if (clamped.x !== bounds.x || clamped.y !== bounds.y) {
        // 화면 밖으로 나간 경우에만 강제 이동 (정상 이동/리사이즈는 건드리지 않음)
        try { win.setBounds(clamped); } catch (e) { /* ignore */ }
      }
      saveWinState(win);
    }, 300);
  };
  win.on('move', onMoveOrResize);
  win.on('resize', onMoveOrResize);

  // 최대화/복원 버튼 아이콘을 실제 상태와 맞추기 위해 렌더러에 알림
  // (더블클릭 최대화, 화면 가장자리 스냅 등 버튼 클릭 없이도 상태가 바뀌는 경우 포함)
  win.on('maximize', () => win.webContents.send('win:maximized-changed', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized-changed', false));

  // X 버튼으로 닫으면 완전 종료하지 않고 트레이로 숨김.
  // 진짜 종료는 트레이 메뉴 "종료"에서만.
  win.on('close', (e) => {
    saveWinState(win);
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
    }
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

// 한 번에 한 개만 실행 (윈도우 시작 시 자동 실행 + 수동 실행이 겹쳐도 창이 두 개 뜨지 않게)
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); }
else app.on('second-instance', () => showMainWindow());

app.whenReady().then(() => {
  if (!gotLock) return;
  app.setAppUserModelId('com.js.projectlog'); // 윈도우 알림에 앱 이름이 제대로 뜨게 함
  setupAutoStart();
  createWindow();
  setTimeout(checkForUpdate, 4000);
  setInterval(checkForUpdate, 6 * 60 * 60 * 1000);
  createTray();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  // 트레이 상주 앱이므로 창이 다 닫혀도(=숨겨져도) 종료하지 않음.
  // 실제 종료는 isQuitting 플래그를 탄 app.quit()에서만 발생.
});
// release 1.3.1
// release 1.3.2
// release 1.3.3
