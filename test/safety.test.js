const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isBlockedIp } = require('../lib/network-guard');
const ytdlp = require('../lib/ytdlp');

test('adres kutusundaki metin yt-dlp seçeneği olamaz', () => {
  for (const bad of ['--exec calc', '-U', 'file:///c:/x', 'ytsearch:x', '', null]) {
    assert.throws(() => ytdlp.infoArgs(bad), /http veya https/);
  }
  const args = ytdlp.infoArgs(' https://ornek.com/?a=1 ', { cookiesFrom: 'none' });
  assert.deepEqual(args.slice(-2), ['--', 'https://ornek.com/?a=1']);
  assert.throws(() => ytdlp.cookieArgs({ cookiesFrom: 'chrome:/x' }));
  assert.deepEqual(ytdlp.cookieArgs({ cookiesFrom: 'firefox' }), ['--cookies-from-browser', 'firefox']);
});

test('yerel ve ayrılmış ağlar engellenir', () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '100.64.0.1', '100.127.255.255', '169.254.169.254', '172.31.0.1', '192.168.1.1',
    '224.0.0.1', '255.255.255.255', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'fe80::1%eth0', 'febf::1', 'fd00::1', 'ff02::1', 'x']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '100.63.255.255', '100.128.0.1', '172.32.0.1', '142.250.1.1', '2a00:1450:4001::1', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test('yt-dlp günde bir kez güncellenir, uygulama yenisini getirirse kopya yenilenir', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvc-ytdlp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundled = path.join(dir, 'yt-dlp.exe');
  const managedDir = path.join(dir, 'user');
  fs.writeFileSync(bundled, 'v1');
  const managed = ytdlp.prepareManagedBinary(bundled, managedDir);
  let calls = 0;
  const runner = async (_bin, args) => { calls++; assert.deepEqual(args, ['-U']); fs.writeFileSync(managed, 'v2-guncel'); };
  assert.equal(await ytdlp.updateIfDue(managed, { runner }), true);
  assert.equal(await ytdlp.updateIfDue(managed, { runner }), false);
  assert.equal(calls, 1);
  ytdlp.prepareManagedBinary(bundled, managedDir);
  assert.equal(fs.readFileSync(managed, 'utf8'), 'v2-guncel');
  fs.writeFileSync(bundled, 'v3-paket');
  ytdlp.prepareManagedBinary(bundled, managedDir);
  assert.equal(fs.readFileSync(managed, 'utf8'), 'v3-paket');
  await assert.rejects(ytdlp.updateIfDue(managed, { runner: async () => { throw new Error('ağ yok'); } }));
  assert.equal(fs.existsSync(path.join(managedDir, 'checked.txt')), false);
});
