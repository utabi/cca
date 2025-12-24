import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { Orchestrator } from './orchestrator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3000;

// Orchestrator初期化
const orchestrator = new Orchestrator();

// ログ履歴（最新100件）
const logHistory = [];
const MAX_LOGS = 100;

// WebSocketクライアント管理
const wsClients = new Set();

// ログをクライアントに送信
orchestrator.on('log', (logEntry) => {
  logHistory.push(logEntry);
  if (logHistory.length > MAX_LOGS) logHistory.shift();
  broadcast({ type: 'log', data: logEntry });
});

// 状態変更をクライアントに送信
orchestrator.on('status', (status) => {
  broadcast({ type: 'status', data: status });
});

// 全クライアントに送信
function broadcast(message) {
  const data = JSON.stringify(message);
  for (const client of wsClients) {
    if (client.readyState === 1) {
      client.send(data);
    }
  }
}

// MIMEタイプ
const mimeTypes = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json'
};

// HTTPサーバー
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // API: タスク投入
  if (url.pathname === '/api/task' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const { task } = JSON.parse(body);
        if (!task) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'task is required' }));
          return;
        }

        // 非同期で実行開始
        orchestrator.executeTask(task).catch(err => {
          orchestrator.log('System', `エラー: ${err.message}`, 'error');
        });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Task started' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  // API: 状態取得
  if (url.pathname === '/api/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ...orchestrator.getStatus(),
      logs: logHistory.slice(-50)
    }));
    return;
  }

  // 静的ファイル配信
  let filePath = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : url.pathname);

  try {
    const stat = fs.statSync(filePath);
    if (stat.isFile()) {
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
  } catch {}

  res.writeHead(404);
  res.end('Not Found');
});

// WebSocketハンドシェイク
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws') {
    socket.destroy();
    return;
  }

  // WebSocketハンドシェイク
  const key = req.headers['sec-websocket-key'];
  const acceptKey = Buffer.from(
    crypto.createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest()
  ).toString('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
  );

  // WebSocketクライアントラッパー
  const client = {
    socket,
    readyState: 1,
    send(data) {
      const buffer = Buffer.from(data);
      const frame = Buffer.alloc(2 + (buffer.length > 125 ? 2 : 0) + buffer.length);
      frame[0] = 0x81; // text frame

      let offset = 1;
      if (buffer.length <= 125) {
        frame[1] = buffer.length;
        offset = 2;
      } else {
        frame[1] = 126;
        frame.writeUInt16BE(buffer.length, 2);
        offset = 4;
      }
      buffer.copy(frame, offset);
      socket.write(frame);
    }
  };

  wsClients.add(client);

  // 初期状態送信
  client.send(JSON.stringify({
    type: 'init',
    data: {
      status: orchestrator.getStatus(),
      logs: logHistory
    }
  }));

  socket.on('close', () => {
    client.readyState = 3;
    wsClients.delete(client);
  });

  socket.on('error', () => {
    client.readyState = 3;
    wsClients.delete(client);
  });
});

server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════╗
║  CCA (Claude Collaborative Agents)         ║
║  Server running at http://localhost:${PORT}   ║
╚════════════════════════════════════════════╝
  `);
});
