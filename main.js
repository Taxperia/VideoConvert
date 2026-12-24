// TaxVideoConvert - Main Process (sağlamlaştırılmış sürüm)
// - Menü gizli
// - ffmpeg-static ve yt-dlp, asar.unpacked veya resources/bin altından çalıştırılır
// - Yerel proxy (CORS + Range)
// - yt-dlp: bilgi/indirme, ffmpeg: trim + encode/mux
// - Renderer ile IPC

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session } = require('electron');
const path = require('path');
const express = require('express');
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

// electron-updater'ı güvenli şekilde yükle
let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
} catch (err) {
  console.warn('[Updater] electron-updater yüklenemedi:', err.message);
}

// ffmpeg-static yerine vendor/ffmpeg kullanıyoruz (daha stabil)
let ffmpegStatic = null;
try {
  ffmpegStatic = require('ffmpeg-static');
} catch (e) {
  // ffmpeg-static yoksa sorun değil, vendor kullanacağız
}
const { isBlockedIp } = require('./lib/network-guard');
const { probeStreams, selectInputs, buildFfmpegArgs } = require('./lib/media');
const ytdlp = require('./lib/ytdlp');

const isDev = !app.isPackaged;

// ----------------------------- Yardımcılar -----------------------------
function unpackedPath(p) {
  if (!p) return p;
  return p.replace(/app\.asar([/\\]?)/, 'app.asar.unpacked$1');
}


// Resmi ffmpeg binary'sini çözümle
function resolveFfmpegBinary() {
  const isWin = process.platform === 'win32';
  const exe = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [];

  // 1) vendor/ffmpeg klasöründen (öncelikli - resmi build)
  candidates.push(path.join(__dirname, 'vendor', 'ffmpeg', exe));
  
  // 2) Paketlenmiş uygulamada resources altından
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'vendor', 'ffmpeg', exe));
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'vendor', 'ffmpeg', exe));
  }

  // 3) ffmpeg-static modülünden (fallback)
  if (ffmpegStatic) {
    candidates.push(unpackedPath(ffmpegStatic));
  }

  for (const p of candidates) {
    try { 
      if (p && fs.existsSync(p)) {
        console.log('[FFmpeg] Using:', p);
        return p; 
      }
    } catch (_) {}
  }
  
  // PATH'ten ffmpeg kullanılabilir
  console.log('[FFmpeg] Using system PATH');
  return 'ffmpeg';
}

// ffmpeg yolunu ayarla
const ffmpegPath = resolveFfmpegBinary();

function buildYtDlpFormatSelection({ height, videoOnly, audioOnly }) {
  if (audioOnly) return 'bestaudio/best';
  if (videoOnly) {
    if (height) return `bestvideo[height=${height}]/bestvideo[height<=${height}]/bestvideo`;
    return 'bestvideo';
  }
  if (height) return `bestvideo[height=${height}]+bestaudio/bestvideo[height<=${height}]+bestaudio/best`;
  return 'bestvideo+bestaudio/best';
}


// yt-dlp ikilisini çözümle: paketli uygulamada resources/bin, geliştirmede vendor, yoksa PATH
function resolveYtDlpBinary() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.resourcesPath || '', 'bin', 'yt-dlp', 'yt-dlp.exe'),
      path.join(__dirname, 'vendor', 'yt-dlp', 'win', 'yt-dlp.exe')
    ];
    for (const p of candidates) if (fs.existsSync(p)) return p;
  }
  return 'yt-dlp';
}

let ytdlpBin = resolveYtDlpBinary();
let ytdlpUpdate = Promise.resolve();

// Siteler sık değiştiği için yt-dlp, uygulama sürümü beklenmeden güncellenir
function startYtDlpUpdate() {
  if (isDev || !path.isAbsolute(ytdlpBin)) return;
  ytdlpBin = ytdlp.prepareManagedBinary(ytdlpBin, path.join(app.getPath('userData'), 'yt-dlp'));
  if (ytdlpBin.startsWith(process.resourcesPath)) return; // kopyalanamadı
  ytdlpUpdate = ytdlp.updateIfDue(ytdlpBin)
    .catch(err => console.warn('[yt-dlp] güncellenemedi:', err.stderr || err.message));
}

async function runYtDlp(args) {
  await ytdlpUpdate; // dosya değişirken çalıştırma
  return ytdlp.run(ytdlpBin, args);
}

// ----------------------------- Proxy (CORS + Range) -----------------------------
const proxyTargets = new Map();
const PROXY_TARGET_TTL_MS = 30 * 60 * 1000;

function makeProxyError(message, statusCode = 403) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function cleanupProxyTargets() {
  const expiresBefore = Date.now() - PROXY_TARGET_TTL_MS;
  for (const [id, entry] of proxyTargets) {
    if (entry.createdAt < expiresBefore) proxyTargets.delete(id);
  }
}

function registerProxyTarget(rawUrl) {
  cleanupProxyTargets();
  const id = crypto.randomBytes(16).toString('hex');
  proxyTargets.set(id, { url: rawUrl, createdAt: Date.now() });
  return id;
}

function isBlockedHostname(hostname) {
  const normalized = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!normalized) return true;
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.lan')
  ) {
    return true;
  }
  return net.isIP(normalized) ? isBlockedIp(normalized) : false;
}

async function resolvePublicAddresses(hostname) {
  const family = net.isIP(hostname);
  const records = family
    ? [{ address: hostname, family }]
    : await dns.promises.lookup(hostname, { all: true, verbatim: true });

  if (!records.length) throw makeProxyError('Proxy target could not be resolved.', 403);
  if (records.some(record => isBlockedIp(record.address))) {
    throw makeProxyError('Proxy target resolves to a private or reserved network.', 403);
  }
  return records;
}

async function buildSafeProxyRequest(rawUrl, rangeHeader) {
  try {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw makeProxyError('Only http and https proxy targets are allowed.', 403);
    }
    if (parsed.username || parsed.password) {
      throw makeProxyError('Proxy targets with credentials are not allowed.', 403);
    }
    if (isBlockedHostname(parsed.hostname)) {
      throw makeProxyError('Proxy target host is private or reserved.', 403);
    }

    const records = await resolvePublicAddresses(parsed.hostname);
    const selected = records[0];
    const headers = {
      'Host': parsed.host,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.youtube.com/',
      'Origin': 'https://www.youtube.com',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9'
    };
    if (rangeHeader) headers['Range'] = String(rangeHeader).slice(0, 128);

    return {
      client: parsed.protocol === 'https:' ? https : http,
      displayUrl: parsed.href,
      options: {
        protocol: parsed.protocol,
        hostname: selected.address,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        servername: parsed.hostname,
        family: selected.family,
        lookup: (hostname, options, callback) => callback(null, selected.address, selected.family),
        timeout: 30000
      }
    };
  } catch (e) {
    if (e.statusCode) throw e;
    throw makeProxyError('Invalid proxy target URL.', 400);
  }
}

const MAX_PROXY_REDIRECTS = 5;

// Yönlendirmeleri izler; her adım yerel ağ denetiminden yeniden geçer
async function openProxyTarget(rawUrl, rangeHeader, signal) {
  let target = rawUrl;
  for (let i = 0; i <= MAX_PROXY_REDIRECTS; i++) {
    const request = await buildSafeProxyRequest(target, rangeHeader);
    const proxRes = await new Promise((resolve, reject) => {
      const proxReq = request.client.get({ ...request.options, signal }, resolve);
      proxReq.on('error', reject);
      proxReq.setTimeout(30000, () => proxReq.destroy(new Error('Proxy request timed out.')));
    });
    if (![301, 302, 303, 307, 308].includes(proxRes.statusCode) || !proxRes.headers.location) return proxRes;
    proxRes.resume();
    target = new URL(proxRes.headers.location, request.displayUrl).href;
  }
  throw makeProxyError('Too many redirects.', 502);
}

async function startProxy() {
  const exapp = express();

  exapp.get('/proxy/:id', async (req, res) => {
    const entry = proxyTargets.get(req.params.id);
    if (!entry) return res.status(404).send('Proxy target expired or not found.');

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    let proxRes;
    try {
      proxRes = await openProxyTarget(entry.url, req.headers['range'], abort.signal);
    } catch (err) {
      if (abort.signal.aborted) return;
      console.warn('[Proxy] Error:', err.message);
      return res.status(err.statusCode || 502).send(err.message);
    }
    proxRes.on('error', () => res.destroy());

    console.log('[Proxy] Response status:', proxRes.statusCode, 'Content-Type:', proxRes.headers['content-type']);
    
    // Content-Type'ı düzelt (video için)
    const contentType = proxRes.headers['content-type'] || 'video/mp4';
    
    // Response header'larını oluştur (undefined olanları filtrele)
    const responseHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': proxRes.headers['accept-ranges'] || 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type',
      'Cache-Control': 'no-cache'
    };
    
    // Opsiyonel header'ları sadece varsa ekle
    if (proxRes.headers['content-length']) {
      responseHeaders['Content-Length'] = proxRes.headers['content-length'];
    }
    if (proxRes.headers['content-range']) {
      responseHeaders['Content-Range'] = proxRes.headers['content-range'];
    }
    
    res.writeHead(proxRes.statusCode || 200, responseHeaders);
    proxRes.pipe(res);
  });

  return new Promise((resolve) => {
    const server = exapp.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      console.log('[Proxy] Started on port', port);
      resolve({ server, port });
    });
  });
}

// ----------------------------- Pencere -----------------------------
// Uygulama yalnızca kendi sayfalarını gösterir; yeni pencere, dış gezinme ve webview kapalıdır
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
});

// Oynatıcının tam ekranı dışında hiçbir tarayıcı izni verilmez
function restrictPermissions() {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'fullscreen'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');
}

let mainWindow = null;
let proxyServer = null;
let proxyPort = null;

function createMainWindow() {
  const bw = new BrowserWindow({
    width: 1100,
    height: 740,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: isDev
    }
  });

  bw.removeMenu();
  Menu.setApplicationMenu(null);

  bw.on('closed', () => { mainWindow = null; });
  bw.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (isDev) bw.webContents.openDevTools({ mode: 'detach' });

  return bw;
}

// ----------------------------- Updater Ayarları -----------------------------
function setupUpdaterEvents() {
  if (!autoUpdater) return; // Updater yoksa çık
  
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    if (isDev) console.log('[Updater] Güncelleme kontrol ediliyor...');
  });

  autoUpdater.on('update-available', (info) => {
    if (isDev) console.log('[Updater] Güncelleme mevcut:', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('updateAvailable', {
        version: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: info.releaseNotes
      });
    }
  });

  autoUpdater.on('update-not-available', (info) => {
    if (isDev) console.log('[Updater] Güncelleme yok, mevcut sürüm güncel.');
  });

  autoUpdater.on('download-progress', (progress) => {
    if (mainWindow) {
      mainWindow.webContents.send('updateProgress', {
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond
      });
    }
  });

  autoUpdater.on('update-downloaded', (info) => {
    if (isDev) console.log('[Updater] Güncelleme indirildi:', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('updateDownloaded', {
        version: info.version
      });
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('[Updater] Hata:', err);
    if (mainWindow) {
      mainWindow.webContents.send('updateError', {
        message: err.message || String(err)
      });
    }
  });
}

// Updater IPC Handlers
ipcMain.handle('checkForUpdates', async () => {
  if (!autoUpdater) return { ok: false, error: 'Updater not available' };
  try {
    const result = await autoUpdater.checkForUpdates();
    return { ok: true, data: result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('downloadUpdate', async () => {
  if (!autoUpdater) return { ok: false, error: 'Updater not available' };
  try {
    await autoUpdater.downloadUpdate();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('installUpdate', () => {
  if (!autoUpdater) return;
  // Silent install - arka planda kurulum yapar, kurulum ekranı göstermez
  autoUpdater.quitAndInstall(true, true);
});

ipcMain.handle('getAppVersion', () => {
  return app.getVersion();
});

app.whenReady().then(async () => {
  restrictPermissions();
  startYtDlpUpdate();
  const { server, port } = await startProxy();
  proxyServer = server;
  proxyPort = port;

  mainWindow = createMainWindow();
  
  // Updater olaylarını ayarla
  setupUpdaterEvents();
  
  // Uygulama başladıktan 3 saniye sonra güncelleme kontrol et (sadece paketli uygulamada)
  if (!isDev && autoUpdater) {
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(err => {
        console.error('[Updater] Kontrol hatası:', err);
      });
    }, 3000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('quit', () => {
  if (proxyServer) proxyServer.close();
});

// ----------------------------- Oturum Durumu -----------------------------
const windowState = new Map(); // Map<webContentsId, { lastVideoInfo, lastVideoUrl }>

// ----------------------------- IPC: Video Bilgisi -----------------------------
ipcMain.handle('fetchVideoInfo', async (event, url, cookiesOptions) => {
  const wcId = event.sender.id;
  try {
    const info = JSON.parse(await runYtDlp(ytdlp.infoArgs(url, cookiesOptions || {})));

    const formats = info.formats || [];
    
    // Tarayıcıda oynatılabilir codec ve format kontrolü
    const isPlayableFormat = (f) => {
      if (!f.url || !f.vcodec || f.vcodec === 'none') return false;
      const vc = f.vcodec.toLowerCase();
      const ext = (f.ext || '').toLowerCase();
      
      // Sadece H.264/AVC codec'li MP4 formatları - en uyumlu
      const isH264 = vc.includes('avc') || vc.includes('h264');
      const isMp4 = ext === 'mp4' || ext === 'm4v';
      
      // VP9 WebM de denenebilir ama H264 MP4 daha güvenilir
      const isVp9Webm = (vc.includes('vp9') || vc.includes('vp09')) && ext === 'webm';
      
      return (isH264 && isMp4) || isVp9Webm;
    };
    
    // Doğrudan dosya, HLS listesinden önce gelir: yerel aracı listenin parçalarını taşımaz.
    // Sonra H264 MP4, sonra kalite
    const previewScore = f =>
      (/^https?$/.test(f.protocol || '') ? 100000 : 0) +
      (f.vcodec.toLowerCase().includes('avc') ? 10000 : 0) +
      (f.height || 0);
    const byPreviewScore = (a, b) => previewScore(b) - previewScore(a);

    // Önce progressive formatları dene (hem video hem ses)
    const progressive = formats
      .filter(f => isPlayableFormat(f) && f.acodec && f.acodec !== 'none')
      .sort(byPreviewScore);

    // Progressive yoksa video-only formatları dene
    const videoOnly = formats
      .filter(f => isPlayableFormat(f) && f.height && f.height <= 720)
      .sort(byPreviewScore);

    const previewFormat = progressive[0] || videoOnly[0] || null;
    const previewId = previewFormat ? registerProxyTarget(previewFormat.url) : null;
    const previewUrl = previewId ? `http://127.0.0.1:${proxyPort}/proxy/${previewId}` : null;
    
    console.log('[Preview] All formats count:', formats.length);
    console.log('[Preview] Progressive (playable) formats:', progressive.length);
    console.log('[Preview] Video-only (playable) formats:', videoOnly.length);
    if (previewFormat) {
      console.log('[Preview] Selected:', previewFormat.format_id, previewFormat.height + 'p', previewFormat.ext, 'vcodec:', previewFormat.vcodec, 'acodec:', previewFormat.acodec);
    } else {
      console.log('[Preview] No suitable format found! Available formats:');
      formats.slice(0, 10).forEach(f => {
        console.log(`  - ${f.format_id}: ${f.ext} ${f.height}p vcodec=${f.vcodec} acodec=${f.acodec}`);
      });
    }

    const slimFormats = formats.map(f => ({
      format_id: f.format_id,
      ext: f.ext,
      vcodec: f.vcodec,
      acodec: f.acodec,
      fps: f.fps,
      height: f.height,
      width: f.width,
      format_note: f.format_note,
      tbr: f.tbr,
      abr: f.abr,
      asr: f.asr,
      container: f.container || null
    }));

    const data = {
      id: info.id,
      title: info.title,
      duration: info.duration,
      thumbnail: info.thumbnail,
      thumbnails: info.thumbnails,
      webpage_url: info.webpage_url || url,
      uploader: info.uploader,
      channel: info.channel,
      formats: slimFormats,
      preview: {
        url: previewUrl,
        format_id: previewFormat ? previewFormat.format_id : null,
        height: previewFormat ? previewFormat.height : null,
        ext: previewFormat ? previewFormat.ext : null
      }
    };

    windowState.set(wcId, { lastVideoInfo: data, lastVideoUrl: url });
    return { ok: true, data };
  } catch (err) {
    console.error('fetchVideoInfo error:', err);
    return { ok: false, error: String(err?.stderr || err?.message || err) };
  }
});

ipcMain.handle('getLastVideoInfo', (event) => {
  const wcId = event.sender.id;
  const s = windowState.get(wcId);
  if (!s || !s.lastVideoInfo) return { ok: false, error: 'Oturumda video bulunamadı.' };
  return { ok: true, data: s.lastVideoInfo };
});

ipcMain.handle('openEditorPage', async (event) => {
  const bw = BrowserWindow.fromWebContents(event.sender);
  await bw.loadFile(path.join(__dirname, 'renderer', 'editor.html'));
  return { ok: true };
});

// Yalnızca kaydet penceresinde seçilen dosyalara yazılır ve gösterilir
const approvedOutputs = new Set();

ipcMain.handle('chooseOutputPath', async (event, { defaultName, extension, defaultPath }) => {
  const bw = BrowserWindow.fromWebContents(event.sender);
  const documentsPath = app.getPath('documents');
  const basePath = defaultPath || documentsPath;
  const fullDefaultPath = path.join(basePath, `${defaultName || 'output'}.${extension || 'mp4'}`);
  
  const { canceled, filePath } = await dialog.showSaveDialog(bw, {
    title: 'Çıkış dosyasını kaydet',
    defaultPath: fullDefaultPath,
    filters: [
      { name: 'Video/Audio', extensions: ['mp4', 'mkv', 'webm', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'mka'] },
      { name: 'Tümü', extensions: ['*'] }
    ]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  approvedOutputs.add(filePath);
  return { ok: true, path: filePath };
});

// ----------------------------- IPC: Dışa Aktarım -----------------------------
ipcMain.handle('startExport', async (event, params) => {
  const {
    url,
    startSec,
    endSec,
    qualityHeight,
    videoCodec,
    audioCodec,
    mode,      // 'both' | 'video' | 'audio'
    outPath,
    cookiesFrom,      // Cookies kaynağı
    cookiesFilePath   // Cookies dosya yolu
  } = params;

  if (!approvedOutputs.has(outPath)) return { ok: false, error: 'Önce kaydetme yolunu seçin.' };

  const needAudio = mode === 'both' || mode === 'audio';
  const needVideo = mode === 'both' || mode === 'video';

  const ytFormat = buildYtDlpFormatSelection({
    height: qualityHeight || null,
    videoOnly: mode === 'video',
    audioOnly: mode === 'audio'
  });

  let tempDir = null;

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvcjob_'));

    await runYtDlp(ytdlp.downloadArgs(url, {
      format: ytFormat,
      output: path.join(tempDir, 'dl.f%(format_id)s.%(ext)s'),
      ffmpegPath,
      cookies: { cookiesFrom, cookiesFilePath }
    }));

    const files = await Promise.all(fs.readdirSync(tempDir).map(async name => {
      const file = path.join(tempDir, name);
      return { path: file, ...await probeStreams(ffmpegPath, file) };
    }));
    const { videoFile, audioFile } = selectInputs(files, { needVideo, needAudio });

    // FFmpeg komutu - doğrudan spawn ile çalıştır (daha stabil)
    await new Promise((resolve, reject) => {
      const args = buildFfmpegArgs({ videoFile, audioFile, startSec, endSec, videoCodec, audioCodec, outPath });

      console.log('[FFmpeg] Command:', ffmpegPath, args.join(' '));
      
      const ffmpegProcess = spawn(ffmpegPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],  // stdin kapalı
        windowsHide: true,
        detached: false
      });
      
      let lastProgress = {};
      const bw = BrowserWindow.fromWebContents(event.sender);
      
      // Progress parsing
      ffmpegProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        for (const line of lines) {
          if (line.startsWith('frame=')) lastProgress.frames = parseInt(line.split('=')[1]);
          if (line.startsWith('fps=')) lastProgress.fps = parseFloat(line.split('=')[1]);
          if (line.startsWith('out_time=')) lastProgress.timemark = line.split('=')[1].trim();
          if (line.startsWith('total_size=')) lastProgress.targetSize = Math.round(parseInt(line.split('=')[1]) / 1024) || undefined;
          if (line.startsWith('speed=')) {
            // Her speed satırında progress gönder
            if (bw && !bw.isDestroyed()) {
              bw.webContents.send('exportProgress', {
                frames: lastProgress.frames,
                fps: lastProgress.fps,
                targetSize: lastProgress.targetSize,
                timemark: lastProgress.timemark
              });
            }
          }
        }
      });
      
      let stderrOutput = '';
      ffmpegProcess.stderr.on('data', (data) => {
        stderrOutput += data.toString();
        // Console'a son satırı yazdır (progress için)
        const lastLine = data.toString().trim().split('\n').pop();
        if (lastLine && lastLine.includes('frame=')) {
          process.stdout.write('\r' + lastLine);
        }
      });
      
      ffmpegProcess.on('error', (err) => {
        console.error('[FFmpeg] Process error:', err);
        reject(new Error(`FFmpeg process error: ${err.message}`));
      });
      
      ffmpegProcess.on('close', (code) => {
        console.log('\n[FFmpeg] Process exited with code:', code);
        if (code === 0) {
          resolve();
        } else {
          // Hata durumunda son 500 karakteri göster
          const errorTail = stderrOutput.slice(-500);
          reject(new Error(`ffmpeg exited with code ${code}: ${errorTail}`));
        }
      });
    });

    return { ok: true, outPath };
  } catch (err) {
    console.error('startExport error', err);
    return { ok: false, error: String(err?.stderr || err?.message || err) };
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
    }
  }
});

// ----------------------------- IPC: Dosyayı Klasörde Göster -----------------------------
ipcMain.handle('revealInFolder', async (event, filePath) => {
  if (!approvedOutputs.has(filePath)) return { ok: false, error: 'Dosya bu oturumda oluşturulmadı.' };
  try {
    shell.showItemInFolder(filePath);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

function sanitizeExternalUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || ''));
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http and https links can be opened.');
  }
  return parsed.href;
}

// ----------------------------- IPC: Harici URL Aç -----------------------------
ipcMain.handle('openExternal', async (event, url) => {
  try {
    await shell.openExternal(sanitizeExternalUrl(url));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// ----------------------------- IPC: Klasör Seçimi -----------------------------
ipcMain.handle('chooseFolder', async (event) => {
  const bw = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(bw, {
    title: 'Klasör Seç',
    properties: ['openDirectory', 'createDirectory']
  });
  if (canceled || !filePaths || filePaths.length === 0) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: filePaths[0] };
});

// ----------------------------- IPC: Cookies Dosyası Seçimi -----------------------------
ipcMain.handle('chooseCookiesFile', async (event) => {
  const bw = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(bw, {
    title: 'cookies.txt Dosyası Seç',
    properties: ['openFile'],
    filters: [
      { name: 'Cookies File', extensions: ['txt'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (canceled || !filePaths || filePaths.length === 0) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: filePaths[0] };
});

// ----------------------------- IPC: Varsayılan Belgeler Yolu -----------------------------
ipcMain.handle('getDefaultDocumentsPath', async () => {
  const documentsPath = app.getPath('documents');
  return { ok: true, path: documentsPath };
});
