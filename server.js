'use strict';
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const UUID = (process.env.UUID || 'ce040891-350d-4555-ab52-52a1cb074d1e').toLowerCase();
const UUID_BYTES = Buffer.from(UUID.replace(/-/g, ''), 'hex');

function buildNodes(req) {
  const us = (process.env.US_DOMAIN || '').trim();
  const sg = (process.env.SG_DOMAIN || '').trim();
  if (us && sg) {
    return [
      { name: '美国-加利福尼亚', domain: us },
      { name: '新加坡', domain: sg },
    ];
  }
  const pub = (process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  if (pub) {
    return [{ name: (process.env.REGION_NAME || 'Railway节点').trim() || 'Railway节点', domain: pub }];
  }
  const host = (req && req.headers && req.headers.host) ? req.headers.host.split(':')[0] : 'localhost';
  return [{ name: '节点', domain: host }];
}

function vlessLink(node) {
  const d = node.domain;
  const params = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    sni: d,
    type: 'ws',
    host: d,
    path: '/ws',
  });
  // URLSearchParams encodes path as %2Fws which is correct
  return `vless://${UUID}@${d}:443?${params.toString()}#${encodeURIComponent(node.name)}`;
}

function subBase64(req) {
  const nodes = buildNodes(req);
  const text = nodes.map(vlessLink).join('\n');
  return Buffer.from(text, 'utf8').toString('base64');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (url.pathname === '/sub') {
    const b64 = subBase64(req);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(b64);
    return;
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

function parseVlessHeader(buf) {
  if (buf.length < 24) return null;
  const version = buf[0];
  const uuid = buf.subarray(1, 17);
  if (!uuid.equals(UUID_BYTES)) return { error: 'bad uuid' };
  const addonLen = buf[17];
  const cmdPos = 18 + addonLen;
  if (buf.length < cmdPos + 1 + 2 + 1) return null;
  const cmd = buf[cmdPos];
  const port = buf.readUInt16BE(cmdPos + 1);
  const addrType = buf[cmdPos + 3];
  let addr = '';
  let addrLen = 0;
  let pos = cmdPos + 4;
  if (addrType === 1) {
    if (buf.length < pos + 4) return null;
    addr = Array.from(buf.subarray(pos, pos + 4)).join('.');
    addrLen = 4;
  } else if (addrType === 2) {
    if (buf.length < pos + 1) return null;
    const len = buf[pos];
    if (buf.length < pos + 1 + len) return null;
    addr = buf.subarray(pos + 1, pos + 1 + len).toString('utf8');
    addrLen = 1 + len;
  } else if (addrType === 3) {
    if (buf.length < pos + 16) return null;
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(pos + i).toString(16));
    addr = parts.join(':');
    addrLen = 16;
  } else {
    return { error: 'bad addr type' };
  }
  const headerLen = pos + addrLen;
  return { version, cmd, port, addr, addrType, headerLen };
}

wss.on('connection', (ws) => {
  let parsed = null;
  let tcp = null;
  let udp = null;
  let udpTarget = null;
  let closed = false;

  function cleanup() {
    if (closed) return;
    closed = true;
    try { if (tcp) tcp.destroy(); } catch {}
    try { if (udp) udp.close(); } catch {}
    try { ws.close(); } catch {}
  }
  ws.on('close', cleanup);
  ws.on('error', cleanup);

  ws.on('message', (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (!parsed) {
      const p = parseVlessHeader(buf);
      if (!p) { ws.close(1002, 'short header'); return; }
      if (p.error) { ws.close(1008, p.error); return; }
      parsed = p;
      // VLESS response header: version + 0
      try { ws.send(Buffer.from([p.version, 0])); } catch {}
      const firstPayload = buf.subarray(p.headerLen);

      if (p.cmd === 1) {
        tcp = net.connect(p.port, p.addr, () => {
          if (firstPayload.length) tcp.write(firstPayload);
        });
        tcp.on('data', (chunk) => { try { ws.send(chunk); } catch {} });
        tcp.on('error', () => cleanup());
        tcp.on('close', () => cleanup());
      } else if (p.cmd === 2) {
        udpTarget = { addr: p.addr, port: p.port };
        udp = dgram.createSocket('udp4');
        udp.on('message', (msg) => {
          const len = Buffer.alloc(2);
          len.writeUInt16BE(msg.length, 0);
          try { ws.send(Buffer.concat([len, msg])); } catch {}
        });
        udp.on('error', () => cleanup());
        if (firstPayload.length) handleUdpPacket(firstPayload);
      } else {
        ws.close(1003, 'mux unsupported');
      }
      return;
    }
    // subsequent data
    if (parsed.cmd === 1) {
      if (tcp && !tcp.destroyed) tcp.write(buf);
    } else if (parsed.cmd === 2) {
      handleUdpPacket(buf);
    }
  });

  function handleUdpPacket(buf) {
    if (!udp || !udpTarget) return;
    let off = 0;
    while (off + 2 <= buf.length) {
      const len = buf.readUInt16BE(off);
      off += 2;
      if (off + len > buf.length) break;
      const pkt = buf.subarray(off, off + len);
      off += len;
      try { udp.send(pkt, udpTarget.port, udpTarget.addr); } catch {}
    }
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`listening on ${PORT}, uuid ${UUID}`);
});
