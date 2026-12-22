// yt-dlp çalıştırma ve kendi kendini güncelleme.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const BROWSERS = new Set(['chrome', 'firefox', 'edge', 'brave', 'opera']);
const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Yalnızca http(s) adresi; "--" ile başlayan metin yt-dlp'ye seçenek olarak gidemez */
function requireHttpUrl(raw) {
  let parsed = null;
  try { parsed = new URL(String(raw || '').trim()); } catch (_) {}
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Geçerli bir http veya https bağlantısı girin.');
  }
  return parsed.href;
}

function cookieArgs({ cookiesFrom, cookiesFilePath } = {}) {
  if (!cookiesFrom || cookiesFrom === 'none') return [];
  if (cookiesFrom === 'file') return cookiesFilePath ? ['--cookies', String(cookiesFilePath)] : [];
  if (!BROWSERS.has(cookiesFrom)) throw new Error('Desteklenmeyen tarayıcı seçimi.');
  return ['--cookies-from-browser', cookiesFrom];
}

function infoArgs(url, cookies) {
  return ['--dump-single-json', '--no-warnings', '--no-playlist', ...cookieArgs(cookies), '--', requireHttpUrl(url)];
}

function downloadArgs(url, { format, output, ffmpegPath, cookies }) {
  const args = ['--format', format, '--no-warnings', '--no-playlist', '--output', output];
  // Yol verilmezse ve ffmpeg PATH'te yoksa görüntü ile ses ayrı kalır
  if (ffmpegPath && path.isAbsolute(ffmpegPath)) args.push('--ffmpeg-location', ffmpegPath);
  return [...args, ...cookieArgs(cookies), '--', requireHttpUrl(url)];
}

function run(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      err.stderr = String(stderr || '').trim();
      reject(err);
    });
  });
}

/**
 * Paketle gelen yt-dlp'yi yazılabilir klasöre kopyalar. Uygulama güncellenip
 * daha yeni bir yt-dlp getirdiyse kopyayı yeniler. Hata olursa paketteki kullanılır.
 */
function prepareManagedBinary(bundled, dir) {
  const target = path.join(dir, path.basename(bundled));
  const stamp = path.join(dir, 'bundled.txt');
  try {
    const st = fs.statSync(bundled);
    const id = `${st.size}-${Math.round(st.mtimeMs)}`;
    let current = '';
    try { current = fs.readFileSync(stamp, 'utf8'); } catch (_) {}
    if (current !== id || !fs.existsSync(target)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(bundled, `${target}.new`);
      fs.renameSync(`${target}.new`, target);
      fs.writeFileSync(stamp, id);
      fs.rmSync(path.join(dir, 'checked.txt'), { force: true });
    }
    return target;
  } catch (err) {
    console.warn('[yt-dlp] kopyalanamadı, paketteki sürüm kullanılacak:', err.message);
    return bundled;
  }
}

/** Günde en çok bir kez resmi sürüme günceller; indirileni yt-dlp SHA-256 ile doğrular */
async function updateIfDue(binary, { now = Date.now(), runner = run } = {}) {
  const checked = path.join(path.dirname(binary), 'checked.txt');
  try {
    if (now - Number(fs.readFileSync(checked, 'utf8')) < UPDATE_INTERVAL_MS) return false;
  } catch (_) {}
  await runner(binary, ['-U'], { timeout: 90 * 1000 });
  fs.writeFileSync(checked, String(now));
  return true;
}

module.exports = { requireHttpUrl, cookieArgs, infoArgs, downloadArgs, run, prepareManagedBinary, updateIfDue };
