// yt-dlp'nin indirdiği dosyalardan doğru görüntü/ses akışını seçer ve
// ffmpeg argümanlarını kurar. Electron'a bağımlı değildir.
const { spawn } = require('child_process');

/** `ffmpeg -i` çıktısından akış türlerini okur (kapak resmi video sayılmaz) */
function parseStreams(stderr) {
  const lines = String(stderr).split(/\r?\n/).filter(l => /^\s*Stream #/.test(l));
  return {
    video: lines.some(l => /: Video: /.test(l) && !/\(attached pic\)/.test(l)),
    audio: lines.some(l => /: Audio: /.test(l))
  };
}

function probeStreams(ffmpegPath, file) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ['-nostdin', '-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', () => resolve(parseStreams(err))); // çıktı verilmediği için kod her zaman 1
  });
}

/** Uzantı güvenilir değildir: .webm hem yalnızca ses hem yalnızca görüntü olabilir */
function selectInputs(files, { needVideo, needAudio }) {
  const pick = (kind, other) =>
    files.find(f => f[kind] && !f[other]) || files.find(f => f[kind]) || null;
  const video = needVideo ? pick('video', 'audio') : null;
  const audio = needAudio ? pick('audio', 'video') : null;
  if (needVideo && !video) throw new Error('İndirilen dosyada görüntü bulunamadı.');
  if (!needVideo && !audio) throw new Error('İndirilen dosyada ses bulunamadı.');
  // Sessiz video olabilir: ses yoksa yalnızca görüntüyü aktar
  return { videoFile: video && video.path, audioFile: audio && audio.path };
}

const VIDEO_OPTIONS = {
  libx264: ['-crf', '18', '-preset', 'veryfast'],
  libx265: ['-crf', '24', '-preset', 'medium'],
  'libvpx-vp9': ['-b:v', '0', '-crf', '28', '-row-mt', '1'],
  'libaom-av1': ['-crf', '28', '-b:v', '0'],
  prores_ks: ['-profile:v', '3']
};
const AUDIO_OPTIONS = {
  aac: ['-b:a', '192k'],
  libopus: ['-b:a', '160k'],
  libmp3lame: ['-b:a', '192k']
};

function buildFfmpegArgs({ videoFile, audioFile, startSec, endSec, videoCodec, audioCodec, outPath }) {
  const args = ['-nostdin', '-hide_banner'];
  const start = Number.isFinite(startSec) && startSec > 0 ? startSec : 0;
  const inputs = [...new Set([videoFile, audioFile].filter(Boolean))];
  for (const file of inputs) {
    // -ss yalnızca ardından gelen girdiyi etkiler; ayrı ses dosyasına da verilmeli
    if (start) args.push('-ss', String(start));
    args.push('-i', file);
  }
  if (Number.isFinite(endSec) && endSec > start) args.push('-t', String(endSec - start));

  if (videoFile) {
    args.push('-map', `${inputs.indexOf(videoFile)}:v:0`);
    args.push('-c:v', videoCodec || 'copy', ...(VIDEO_OPTIONS[videoCodec] || []));
  } else args.push('-vn');

  if (audioFile) {
    args.push('-map', `${inputs.indexOf(audioFile)}:a:0`);
    args.push('-c:a', audioCodec || 'copy', ...(AUDIO_OPTIONS[audioCodec] || []));
  } else args.push('-an');

  args.push('-max_muxing_queue_size', '16384', '-threads', '4', '-y', '-progress', 'pipe:1', outPath);
  return args;
}

module.exports = { parseStreams, probeStreams, selectInputs, buildFfmpegArgs };
