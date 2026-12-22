// Önizleme aracısının yerel/ayrılmış ağlara istek göndermesini engeller (SSRF).
const net = require('net');

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  // ::/96 ve çeviri önekleri IPv4 adresi gizleyebilir
  ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]
]) blocked.addSubnet(address, prefix, 'ipv6');

function isBlockedIp(address) {
  const plain = String(address).split('%')[0];
  const family = net.isIP(plain);
  if (!family) return true;
  // ::ffff:a.b.c.d biçimini BlockList IPv4 kurallarıyla eşleştirir
  return blocked.check(plain, family === 4 ? 'ipv4' : 'ipv6');
}

module.exports = { isBlockedIp };
