import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { attachWebSocketServer } from './server/wsServer.js';
import { GameRoom } from './server/GameRoom.js';
import { CODE_ALPHABET, sanitizeName } from './shared/constants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function generateRoomCode(rooms) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-5);
}

export function createGameServer(options = {}) {
  const rooms = new Map();
  const clientSessions = new Map();
  const ipCounts = new Map();
  const disconnectTimers = new Map();

  const reconnectGraceMs = Number.isFinite(options.reconnectGraceMs) ? options.reconnectGraceMs : 20000;
  const maxRooms = Number.isFinite(options.maxRooms) ? options.maxRooms : Number(process.env.MAX_ROOMS || 100);
  const maxConnectionsPerIp = Number.isFinite(options.maxConnectionsPerIp)
    ? options.maxConnectionsPerIp
    : Number(process.env.MAX_CONN_PER_IP || 8);
  const lobbyIdleMs = Number.isFinite(options.lobbyIdleMs)
    ? options.lobbyIdleMs
    : Number(process.env.LOBBY_IDLE_MS || 15 * 60 * 1000);
  const maxMessagesPerSec = Number.isFinite(options.maxMessagesPerSec)
    ? options.maxMessagesPerSec
    : Number(process.env.MAX_WS_MSG_PER_SEC || 20);

  let nextPlayerId = 1;
  const publicDir = path.join(__dirname, 'public');
  const sharedDir = path.join(__dirname, 'shared');

  const httpServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    let pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }

    if (pathname === '/net-config.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end("window.DOTS_NET = { transport: 'ws' };\n");
      return;
    }

    let filePath;
    if (pathname === '/server/GameRoom.js') {
      filePath = path.join(__dirname, 'server', 'GameRoom.js');
    } else if (pathname.startsWith('/shared/')) {
      const rel = path.normalize(pathname.slice('/shared/'.length));
      filePath = path.join(sharedDir, rel);
      if (!filePath.startsWith(sharedDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
    } else {
      if (pathname === '/') pathname = '/index.html';
      const rel = path.normalize(pathname.slice(1));
      filePath = path.join(publicDir, rel);
      if (!filePath.startsWith(publicDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    });
  });

  function broadcastToRoom(room, payload) {
    for (const [client, sess] of clientSessions.entries()) {
      if (sess.roomCode === room.code) {
        client.sendJSON(payload);
      }
    }
  }

  function leaveCurrentRoom(client, sess, immediate = false) {
    if (!sess.roomCode) return;
    const room = rooms.get(sess.roomCode);
    const oldCode = sess.roomCode;
    sess.roomCode = null;
    if (!room) return;

    const timerKey = `${oldCode}:${sess.playerId}`;
    if (disconnectTimers.has(timerKey)) {
      clearTimeout(disconnectTimers.get(timerKey));
      disconnectTimers.delete(timerKey);
    }

    if (immediate) {
      room.removePlayer(sess.playerId);
      broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot() });
      if (room.isEmpty()) rooms.delete(oldCode);
      return;
    }

    room.markDisconnected(sess.playerId);
    broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot() });
    const t = setTimeout(() => {
      disconnectTimers.delete(timerKey);
      const r = rooms.get(oldCode);
      if (!r) return;
      r.removePlayer(sess.playerId);
      broadcastToRoom(r, { type: 'room_snapshot', room: r.getSnapshot() });
      if (r.isEmpty()) rooms.delete(oldCode);
    }, reconnectGraceMs);
    disconnectTimers.set(timerKey, t);
  }

  attachWebSocketServer(httpServer, (client, req) => {
    const ip =
      (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() ||
      req.socket.remoteAddress ||
      'local';
    const currentIpCount = ipCounts.get(ip) || 0;
    if (currentIpCount >= maxConnectionsPerIp) {
      client.sendJSON({ type: 'error', code: 'CONN_LIMIT', message: 'Too many connections from this IP' });
      client.close(1008);
      return;
    }
    ipCounts.set(ip, currentIpCount + 1);

    const sess = {
      playerId: `p_${nextPlayerId++}`,
      token: crypto.randomUUID(),
      name: 'Player',
      roomCode: null,
      ip,
      rateStart: Date.now(),
      rateCount: 0,
    };
    clientSessions.set(client, sess);

    client.sendJSON({ type: 'welcome', playerId: sess.playerId, token: sess.token });

    client.on('message', (raw) => {
      const now = Date.now();
      if (now - sess.rateStart > 1000) {
        sess.rateStart = now;
        sess.rateCount = 0;
      }
      sess.rateCount += 1;
      if (sess.rateCount > maxMessagesPerSec) {
        client.sendJSON({ type: 'error', code: 'RATE_LIMIT', message: 'Slow down!' });
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        client.sendJSON({ type: 'pong', t: msg.t });
        return;
      }

      if (msg.type === 'create_room') {
        if (rooms.size >= maxRooms) {
          client.sendJSON({ type: 'error', code: 'MAX_ROOMS', message: 'Server room cap reached' });
          return;
        }
        leaveCurrentRoom(client, sess, true);
        const code = generateRoomCode(rooms);
        const room = new GameRoom({
          code,
          mode: msg.mode || 'classic',
          gridSize: msg.gridSize,
          timerSec: msg.timerSec,
          hostId: sess.playerId,
        });
        sess.name = sanitizeName(msg.name);
        const joined = room.addPlayer({ id: sess.playerId, token: sess.token, name: sess.name });
        rooms.set(code, room);
        sess.roomCode = code;
        client.sendJSON({
          type: 'joined_room',
          code,
          seat: joined.seat,
          token: sess.token,
          playerId: sess.playerId,
          room: room.getSnapshot(),
        });
        return;
      }

      if (msg.type === 'join_room') {
        const code = String(msg.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        const room = rooms.get(code);
        if (!room) {
          client.sendJSON({ type: 'error', code: 'NOT_FOUND', message: `Room ${code || '?'} not found` });
          return;
        }
        leaveCurrentRoom(client, sess, true);
        sess.name = sanitizeName(msg.name);
        const joined = room.addPlayer({ id: sess.playerId, token: sess.token, name: sess.name });
        if (joined.error) {
          client.sendJSON({ type: 'error', code: 'ROOM_FULL', message: joined.error });
          return;
        }
        sess.roomCode = code;
        client.sendJSON({
          type: 'joined_room',
          code,
          seat: joined.seat,
          token: sess.token,
          playerId: sess.playerId,
          room: room.getSnapshot(),
        });
        broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot() });
        return;
      }

      if (msg.type === 'rejoin_room') {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          client.sendJSON({ type: 'error', code: 'NOT_FOUND', message: 'Room expired' });
          return;
        }
        const res = room.rejoinPlayer(msg.token);
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'REJOIN_FAIL', message: res.error });
          return;
        }
        const timerKey = `${code}:${res.playerId}`;
        if (disconnectTimers.has(timerKey)) {
          clearTimeout(disconnectTimers.get(timerKey));
          disconnectTimers.delete(timerKey);
        }
        sess.playerId = res.playerId;
        sess.token = msg.token;
        sess.name = res.name;
        sess.roomCode = code;
        client.sendJSON({
          type: 'joined_room',
          code,
          seat: res.seat,
          token: sess.token,
          playerId: sess.playerId,
          room: room.getSnapshot(),
        });
        broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot() });
        return;
      }

      if (msg.type === 'leave_room') {
        leaveCurrentRoom(client, sess, true);
        return;
      }

      const room = sess.roomCode ? rooms.get(sess.roomCode) : null;
      if (!room) {
        client.sendJSON({ type: 'error', code: 'NO_ROOM', message: 'Join or create a room first' });
        return;
      }

      if (msg.type === 'update_settings') {
        const res = room.updateSettings(sess.playerId, msg);
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'SETTINGS_ERR', message: res.error });
          return;
        }
        broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot() });
        return;
      }

      if (msg.type === 'set_ready') {
        const res = room.setReady(sess.playerId, msg.ready);
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'READY_ERR', message: res.error });
          return;
        }
        broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot(), started: Boolean(res.started) });
        return;
      }

      if (msg.type === 'start_match') {
        const res = room.startMatch();
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'START_ERR', message: res.error });
          return;
        }
        broadcastToRoom(room, { type: 'room_snapshot', room: room.getSnapshot(), started: true });
        return;
      }

      if (msg.type === 'draw_edge' || msg.type === 'use_ability') {
        const res = room.handleMove(sess.playerId, {
          edgeId: msg.edgeId || msg.targetId,
          abilityId: msg.type === 'use_ability' ? msg.abilityId : msg.abilityId || null,
        });
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'MOVE_ERR', message: res.error });
          return;
        }
        broadcastToRoom(room, {
          type: 'move_applied',
          room: room.getSnapshot(),
          events: res.events,
        });
        return;
      }

      if (msg.type === 'rematch_request') {
        const res = room.handleRematch(sess.playerId);
        if (res.error) {
          client.sendJSON({ type: 'error', code: 'REMATCH_ERR', message: res.error });
          return;
        }
        broadcastToRoom(room, {
          type: 'room_snapshot',
          room: room.getSnapshot(),
          started: Boolean(res.started),
        });
      }
    });

    client.on('close', () => {
      leaveCurrentRoom(client, sess, false);
      clientSessions.delete(client);
      const nextCount = (ipCounts.get(ip) || 1) - 1;
      if (nextCount <= 0) ipCounts.delete(ip);
      else ipCounts.set(ip, nextCount);
    });
  });

  // Periodic sweep for idle rooms & turn timers
  const sweepInterval = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const timeoutRes = room.checkTurnTimeout(now);
      if (timeoutRes) {
        broadcastToRoom(room, {
          type: 'move_applied',
          room: room.getSnapshot(),
          events: timeoutRes.events,
        });
      }
      if (now - room.lastActivity > lobbyIdleMs && room.getConnectedCount() === 0) {
        rooms.delete(code);
      }
    }
  }, 1000);
  sweepInterval.unref?.();

  return { httpServer, rooms, close: () => new Promise((r) => { clearInterval(sweepInterval); httpServer.close(r); }) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { httpServer } = createGameServer();
  httpServer.listen(port, () => {
    console.log(`Dots & Boxes server listening on http://localhost:${port}`);
  });
}
