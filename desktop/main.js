// EcoCAD 3D — programa para Windows.
// O programa instalado é só a "casca": a cada abertura ele busca a versão mais nova do EcoCAD
// no endereço da internet (GitHub Pages) e guarda uma cópia. Sem internet, abre a última cópia.
// As bibliotecas (3D, PDF) vão dentro do instalador, então tudo funciona offline.
const { app, BrowserWindow, dialog, ipcMain, protocol, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const pkg = require('./package.json');

const APP_URL = String(process.env.ECOCAD_URL || (pkg.ecocad && pkg.ecocad.url) || '').replace(/\/?$/, '/');
// endereços das bibliotecas no HTML → cópia local dentro do programa
const VENDOR = {
  'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js': 'three.min.js',
  'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js': 'OrbitControls.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js': 'jspdf.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/': 'pdfjs/',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
let projectPath = null; // arquivo do projeto aberto (Ctrl+S grava nele)
let lastDir = null;
let pendingFile = null;
let shellUpdate = null, shellNext = null; // atualização do próprio programa (instalador)
let closeGuard = false, allowClose = false; // a página pergunta "salvar alterações?" antes de fechar

// cópia de recuperação do desenho (só enquanto há alteração não salva) — arquivo na pasta temporária do Windows
const recFile = () => path.join(app.getPath('temp'), 'EcoCAD', 'recuperacao.ecocad');

// últimos projetos abertos/salvos (até 10), para escolher ao abrir o programa
const recentsFile = () => path.join(app.getPath('userData'), 'recentes.json');
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// miniatura de cada projeto (imagem do 3D na hora de salvar/abrir), guardada à parte
const thumbFile = p => path.join(app.getPath('userData'), 'miniaturas', require('crypto').createHash('sha1').update(path.resolve(p).toLowerCase()).digest('hex') + '.jpg');
function readRecents() {
  try { const L = JSON.parse(fs.readFileSync(recentsFile(), 'utf8')); return Array.isArray(L) ? L.filter(r => r && typeof r.path === 'string') : []; } catch (e) { return []; }
}
function addRecent(p) {
  if (!p) return;
  try {
    const L = readRecents().filter(r => !samePath(r.path, p));
    L.unshift({ path: p, at: new Date().toISOString() });
    fs.mkdirSync(path.dirname(recentsFile()), { recursive: true });
    fs.writeFileSync(recentsFile(), JSON.stringify(L.slice(0, 10), null, 1));
    if (app.addRecentDocument) app.addRecentDocument(p); // também aparece no ícone da barra de tarefas (botão direito)
  } catch (e) { /* lista de recentes é só conveniência */ }
}

const cacheFile = () => path.join(app.getPath('userData'), 'app', 'index.html');

async function refreshApp() {
  if (!/^https?:\/\//.test(APP_URL)) return 'sem-endereco';
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const r = await net.fetch(APP_URL + 'index.html?t=' + Date.now(), { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    if (!r.ok) return 'erro ' + r.status;
    const html = await r.text();
    if (!html.includes('EcoCAD')) return 'conteudo-invalido';
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    const old = fs.existsSync(cacheFile()) ? fs.readFileSync(cacheFile(), 'utf8') : '';
    if (old !== html) fs.writeFileSync(cacheFile(), html);
    return old !== html ? 'atualizado' : 'igual';
  } catch (e) {
    return 'offline';
  }
}

function localHtml() {
  if (fs.existsSync(cacheFile())) return fs.readFileSync(cacheFile(), 'utf8');
  return fs.readFileSync(path.join(__dirname, 'fallback', 'index.html'), 'utf8');
}

function rewrite(html) {
  for (const [u, f] of Object.entries(VENDOR)) html = html.split(u).join('app://ecocad/vendor/' + f);
  return html;
}

function fileFromArgv(argv) {
  return argv.slice(1).find(a => /\.ecocad(\.json)?$/i.test(a) && fs.existsSync(a)) || null;
}

function sendFile(p) {
  if (!p || !win) return;
  try {
    const text = fs.readFileSync(p, 'utf8');
    projectPath = p;
    lastDir = path.dirname(p);
    addRecent(p);
    win.webContents.send('open-file', { name: path.basename(p), path: p, text });
  } catch (e) {
    dialog.showErrorBox('EcoCAD 3D', 'Não foi possível abrir ' + p + '\n' + e.message);
  }
}

const FILTERS = {
  ecocad: { name: 'Projeto EcoCAD', extensions: ['ecocad', 'json'] },
  json: { name: 'Projeto EcoCAD', extensions: ['ecocad', 'json'] },
  pdf: { name: 'PDF', extensions: ['pdf'] },
  zip: { name: 'Arquivo ZIP', extensions: ['zip'] },
  dxf: { name: 'DXF', extensions: ['dxf'] },
  ifc: { name: 'IFC', extensions: ['ifc'] },
  csv: { name: 'CSV', extensions: ['csv'] },
  png: { name: 'Imagem PNG', extensions: ['png'] },
};

function setupIpc() {
  ipcMain.handle('version', () => app.getVersion());
  // engrenagem › Buscar atualização agora: baixa o EcoCAD mais novo; a página recarrega se mudou
  ipcMain.handle('update-now', async () => refreshApp());
  ipcMain.handle('info', () => ({ shell: app.getVersion(), url: APP_URL, shellUpdate, shellNext }));
  ipcMain.handle('install-shell', () => {
    try { const { autoUpdater } = require('electron-updater'); setImmediate(() => autoUpdater.quitAndInstall(true, true)); return true; } catch (e) { return false; }
  });

  ipcMain.handle('temp-save', async (_e, text) => {
    try { const f = recFile(); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f + '.tmp', text); await fs.promises.rename(f + '.tmp', f); return true; } catch (e) { return false; }
  });
  ipcMain.handle('temp-load', async () => {
    try { const f = recFile(); if (!fs.existsSync(f)) return null; const st = await fs.promises.stat(f); return { text: await fs.promises.readFile(f, 'utf8'), mtime: st.mtime.toISOString() }; } catch (e) { return null; }
  });
  ipcMain.handle('temp-clear', async () => { try { await fs.promises.unlink(recFile()); } catch (e) {} return true; });
  ipcMain.handle('close-guard', () => { closeGuard = true; return true; });
  ipcMain.handle('close-now', () => { allowClose = true; setImmediate(() => win && win.close()); return true; });
  ipcMain.handle('new-project', () => { projectPath = null; return true; });

  ipcMain.handle('save', async (_e, { name, data, opts }) => {
    try {
      opts = opts || {};
      let target = null;
      if (opts.project && projectPath && !opts.saveAs) target = projectPath;
      if (!target) {
        const ext = (String(name).split('.').pop() || '').toLowerCase();
        const base = lastDir || app.getPath('documents');
        const r = await dialog.showSaveDialog(win, {
          title: opts.project ? 'Salvar projeto' : 'Salvar arquivo',
          defaultPath: path.join(base, opts.project && projectPath ? path.basename(projectPath) : name),
          filters: [FILTERS[ext] || { name: ext.toUpperCase(), extensions: [ext] }, { name: 'Todos os arquivos', extensions: ['*'] }],
        });
        if (r.canceled || !r.filePath) return { ok: false, canceled: true };
        target = r.filePath;
      }
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
      fs.writeFileSync(target, buf);
      lastDir = path.dirname(target);
      if (opts.project) { projectPath = target; addRecent(target); }
      return { ok: true, path: target, name: path.basename(target) };
    } catch (e) {
      return { ok: false, err: e.message };
    }
  });

  ipcMain.handle('open-project', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Abrir projeto',
      defaultPath: lastDir || app.getPath('documents'),
      properties: ['openFile'],
      filters: [FILTERS.ecocad, { name: 'Todos os arquivos', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    const text = fs.readFileSync(p, 'utf8');
    projectPath = p;
    lastDir = path.dirname(p);
    addRecent(p);
    return { name: path.basename(p), path: p, text };
  });

  // lista dos últimos projetos que ainda existem no disco
  ipcMain.handle('recent-list', async () => {
    const out = [];
    for (const r of readRecents()) {
      try {
        const st = await fs.promises.stat(r.path); if (!st.isFile()) continue;
        let thumb = null; try { thumb = 'data:image/jpeg;base64,' + (await fs.promises.readFile(thumbFile(r.path))).toString('base64'); } catch (e) { /* sem miniatura ainda */ }
        out.push({ path: r.path, name: path.basename(r.path), dir: path.dirname(r.path), at: r.at, mtime: st.mtime.toISOString(), thumb });
      } catch (e) { /* movido ou apagado */ }
    }
    return out;
  });
  // miniatura do projeto aberto agora (a página manda a imagem do 3D)
  ipcMain.handle('recent-thumb', async (_e, dataUrl) => {
    try {
      const m = /^data:image\/(?:jpeg|png);base64,(.+)$/.exec(String(dataUrl || ''));
      if (!m || !projectPath) return false;
      const f = thumbFile(projectPath); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f, Buffer.from(m[1], 'base64')); return true;
    } catch (e) { return false; }
  });
  // tirar da lista de recentes (o arquivo continua no disco)
  ipcMain.handle('recent-remove', async (_e, p) => {
    try { const L = readRecents().filter(r => !samePath(r.path, p)); fs.writeFileSync(recentsFile(), JSON.stringify(L, null, 1)); try { await fs.promises.unlink(thumbFile(p)); } catch (e) {} return true; } catch (e) { return false; }
  });
  // reabrir um projeto da lista (só caminhos que estão na lista)
  ipcMain.handle('recent-open', async (_e, p) => {
    if (!p || !readRecents().some(r => samePath(r.path, p))) return null;
    try {
      const text = await fs.promises.readFile(p, 'utf8');
      projectPath = p;
      lastDir = path.dirname(p);
      addRecent(p);
      return { name: path.basename(p), path: p, text };
    } catch (e) { return null; }
  });
}

async function createWindow() {
  protocol.handle('app', async req => {
    const u = new URL(req.url);
    const p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '/index.html') {
      return new Response(rewrite(localHtml()), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (p.startsWith('/vendor/')) {
      const f = path.join(__dirname, 'vendor', p.slice('/vendor/'.length));
      if (!f.startsWith(path.join(__dirname, 'vendor'))) return new Response('', { status: 403 });
      return net.fetch(pathToFileURL(f).toString());
    }
    return new Response('', { status: 404 });
  });

  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'EcoCAD 3D',
    autoHideMenuBar: true,
    backgroundColor: '#1d2226',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  // links externos abrem no navegador
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // F12 abre as ferramentas de diagnóstico; F5 recarrega
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F12') win.webContents.toggleDevTools();
    if (i.key === 'F5') win.webContents.reload();
  });
  win.webContents.on('did-finish-load', () => { if (pendingFile) { sendFile(pendingFile); pendingFile = null; } });
  // X da janela: se a página sabe perguntar "salvar alterações?", ela decide; senão fecha direto
  win.webContents.on('did-start-loading', () => { closeGuard = false; });
  win.webContents.on('render-process-gone', () => { closeGuard = false; });
  win.on('close', e => { if (closeGuard && !allowClose) { e.preventDefault(); win.webContents.send('close-request'); } });

  const st = await refreshApp();
  console.log('EcoCAD: atualização do app →', st);
  await win.loadURL('app://ecocad/index.html');
}

app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  sendFile(fileFromArgv(argv));
});

app.whenReady().then(async () => {
  setupIpc();
  pendingFile = fileFromArgv(process.argv);
  await createWindow();
  // atualização do próprio instalador (raro): baixa em segundo plano e instala ao fechar
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', i => { shellUpdate = 'pronto'; shellNext = i && i.version; });
    autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 3600 * 1000);
  } catch (e) { /* sem atualizador em modo de desenvolvimento */ }
});

app.on('window-all-closed', () => app.quit());
