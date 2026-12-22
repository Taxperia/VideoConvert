const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ffmpeg = require('ffmpeg-static');
const { probeStreams, selectInputs, buildFfmpegArgs } = require('../lib/media');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvc-test-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const run = (...args) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args]);
const video = ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=4'];
// İlk 2 saniye sessiz, sonrası ton: kesimin sese de uygulandığını gösterir
const audio = ['-f', 'lavfi', '-i', 'aevalsrc=if(gte(t\\,2)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=4'];
const at = name => path.join(dir, name);
const probeAll = names => Promise.all(names.map(async n => ({ path: at(n), ...await probeStreams(ffmpeg, at(n)) })));

test.before(() => {
  run(...audio, '-c:a', 'libopus', at('dl.f251.webm'));
  run(...video, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', at('dl.f313.webm'));
  run(...video, ...audio, '-c:v', 'libx264', '-c:a', 'aac', at('dl.f18.mp4'));
});

test('VP9 ve Opus ayrı .webm geldiğinde ikisi de çıktıya girer', async () => {
  const picked = selectInputs(await probeAll(['dl.f251.webm', 'dl.f313.webm']), { needVideo: true, needAudio: true });
  assert.deepEqual(picked, { videoFile: at('dl.f313.webm'), audioFile: at('dl.f251.webm') });
  run(...buildFfmpegArgs({ ...picked, startSec: 0, endSec: 3, outPath: at('out.webm') }).slice(0, -1), at('out.webm'));
  assert.deepEqual(await probeStreams(ffmpeg, at('out.webm')), { video: true, audio: true });
});

test('kesim başlangıcı ayrı ses dosyasına da uygulanır', async () => {
  const args = buildFfmpegArgs({
    videoFile: at('dl.f313.webm'), audioFile: at('dl.f251.webm'), startSec: 2.2, endSec: 3.2,
    videoCodec: 'libx264', audioCodec: 'aac', outPath: at('cut.mp4')
  });
  run(...args);
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', at('cut.mp4'), '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' });
  const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(r.stderr)[1]);
  assert.ok(mean > -20, `ses kaymış, ortalama ${mean} dB`);
});

test('yalnızca ses modunda birleşik .mp4 kullanılabilir', async () => {
  const picked = selectInputs(await probeAll(['dl.f18.mp4']), { needVideo: false, needAudio: true });
  run(...buildFfmpegArgs({ ...picked, startSec: 0, endSec: 2, audioCodec: 'libmp3lame', outPath: at('out.mp3') }));
  assert.deepEqual(await probeStreams(ffmpeg, at('out.mp3')), { video: false, audio: true });
});

test('birleşik dosya tek girdi olur, sessiz video aktarılır, boş indirme hata verir', async () => {
  const both = selectInputs(await probeAll(['dl.f18.mp4']), { needVideo: true, needAudio: true });
  assert.equal(buildFfmpegArgs({ ...both, outPath: 'x' }).filter(a => a === '-i').length, 1);
  const silent = selectInputs(await probeAll(['dl.f313.webm']), { needVideo: true, needAudio: true });
  assert.equal(silent.audioFile, null);
  assert.throws(() => selectInputs([], { needVideo: true, needAudio: true }), /görüntü bulunamadı/);
});
