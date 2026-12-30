// Unified client transport supporting:
// 1. Dedicated RFC 6455 WebSockets (server.js / Render)
// 2. Serverless WebRTC P2P host-in-browser (Cloudflare Pages + Trystero MQTT)
//
// Key reliability guarantees:
// - Acknowledged P2P join handshake with bounded retries and timeout (no fixed 650ms guess)
// - P2P host turn-timeout sweep matching server.js
// - Explicit host_left / room_closed message when host leaves
// - Full timer & room cleanup on leave/retry before creating a new room

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TRYSTERO_MQTT_URL = 'https://esm.sh/trystero@0.21.0/mqtt';
const JOIN_RETRY_MS = 900;
const JOIN_TIMEOUT_MS = 15000;

export function normalizeRoomCode(raw) {
  const s = String(raw || '').trim();
  const urlMatch = s.match(/[?&]room=([A-Za-z0-9]+)/i);
  const candidate = urlMatch ? urlMatch[1] : s;
  return candidate.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function randomId(prefix = 'p') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

export class WsTransport {
  constructor() {
    this.mode = 'ws';
    this.url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`;
    this.ws = null;
    this.closed = false;
    this.reconnectTimer = null;
    this.listeners = { status: [], message: [] };
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn);
  }

  _emit(event, payload) {
    for (const fn of this.listeners[event] || []) fn(payload);
  }

  connect() {
    this.closed = false;
    clearTimeout(this.reconnectTimer);
    this._emit('status', 'connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.closed) return;
      this._emit('status', 'online');
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      this._emit('message', msg);
    });

    ws.addEventListener('close', () => {
      if (this.closed) return;
      this._emit('status', 'offline');
      this.reconnectTimer = setTimeout(() => {
        if (!this.closed && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) {
          this.connect();
        }
      }, 2200);
    });

    ws.addEventListener('error', () => {
      this._emit('status', 'offline');
    });
  }

  send(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (msg?.type !== 'leave_room' && msg?.type !== 'ping') {
      this._emit('message', {
        type: 'error',
        code: 'OFFLINE',
        message: 'Connection lost. Try again in a moment, or play vs AI.',
      });
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }
}

export class P2pTransport {
  constructor() {
    this.mode = 'p2p';
    this.listeners = { status: [], message: [] };
    this.selfId = randomId('p2p');
    this.token = randomId('tok');
    this.isHost = false;
    this.room = null;
    this.gameRoom = null;
    this.sendAction = null;
    this.peerPlayers = new Map();
    this.connectedPeerIds = new Set();

    // Join ack & timeout state
    this.pendingJoin = null; // { code, name, retryTimer, timeoutTimer, attempts }
    this.sweepTimer = null;
    this.activeCode = null;
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn);
  }

  _emit(event, payload) {
    for (const fn of this.listeners[event] || []) fn(payload);
  }

  connect() {
    this._emit('status', 'ready');
  }

  _clearPendingJoin() {
    if (!this.pendingJoin) return;
    clearInterval(this.pendingJoin.retryTimer);
    clearTimeout(this.pendingJoin.timeoutTimer);
    this.pendingJoin = null;
  }

  _stopSweep() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  _cleanupRoom() {
    this._clearPendingJoin();
    this._stopSweep();
    if (this.room) {
      try {
        this.room.leave();
      } catch {}
    }
    this.room = null;
    this.sendAction = null;
    this.gameRoom = null;
    this.isHost = false;
    this.activeCode = null;
    this.peerPlayers.clear();
    this.connectedPeerIds.clear();
  }

  async _joinSignaling(code) {
    const mod = await import(/* @vite-ignore */ TRYSTERO_MQTT_URL);
    const room = mod.joinRoom({ appId: 'slop-connect-the-dots-v1' }, `ROOM-${code}`);
    const [sendPacket, getPacket] = room.makeAction('dots');
    this.room = room;
    this.sendAction = sendPacket;
    this.activeCode = code;

    room.onPeerJoin((peerId) => {
      this.connectedPeerIds.add(peerId);
      if (this.isHost && this.gameRoom) {
        sendPacket({ type: 'room_snapshot', room: this.gameRoom.getSnapshot() }, peerId);
      } else if (this.pendingJoin && this.pendingJoin.code === code) {
        this._sendJoinRequest(peerId);
      }
    });

    room.onPeerLeave((peerId) => {
      this.connectedPeerIds.delete(peerId);
      if (this.isHost && this.gameRoom) {
        const pid = this.peerPlayers.get(peerId);
        if (pid) {
          this.gameRoom.markDisconnected(pid);
          this._broadcastSnapshot();
        }
      } else if (!this.isHost && this.activeCode === code) {
        this._emit('message', {
          type: 'room_closed',
          reason: 'host_left',
          message: 'Host disconnected. Return to modes or start a new room.',
        });
      }
    });

    getPacket((data, peerId) => {
      if (this.isHost) {
        this._handleHostMessage(data, peerId);
      } else {
        if (data?.type === 'joined_room' && this.pendingJoin) {
          this._clearPendingJoin();
          this._emit('status', 'online');
        }
        if (data?.type === 'error' && this.pendingJoin && (data.code === 'ROOM_FULL' || data.code === 'NOT_FOUND')) {
          this._clearPendingJoin();
        }
        this._emit('message', data);
      }
    });
  }

  _sendJoinRequest(targetPeerId = null) {
    if (!this.pendingJoin || !this.sendAction) return;
    const payload = {
      type: 'join_room',
      code: this.pendingJoin.code,
      name: this.pendingJoin.name,
      playerId: this.selfId,
      token: this.token,
    };
    if (targetPeerId) {
      this.sendAction(payload, targetPeerId);
    } else {
      this.sendAction(payload);
    }
  }

  _startHostSweep() {
    this._stopSweep();
    this.sweepTimer = setInterval(() => {
      if (!this.isHost || !this.gameRoom) {
        this._stopSweep();
        return;
      }
      const timeoutRes = this.gameRoom.checkTurnTimeout(Date.now());
      if (timeoutRes) {
        const pkt = { type: 'move_applied', room: this.gameRoom.getSnapshot(), events: timeoutRes.events };
        this._emit('message', pkt);
        this.sendAction?.(pkt);
      }
    }, 1000);
  }

  _broadcastSnapshot(extra = {}) {
    if (!this.gameRoom) return;
    const payload = { type: 'room_snapshot', room: this.gameRoom.getSnapshot(), ...extra };
    this._emit('message', payload);
    this.sendAction?.(payload);
  }

  _handleHostMessage(msg, peerId) {
    if (!this.gameRoom || !msg) return;

    if (msg.type === 'join_room') {
      const pid = msg.playerId || randomId('guest');
      const existingSeat = this.gameRoom.getSeatByPlayerId(pid);
      if (existingSeat !== -1) {
        // Idempotent ack for retried join requests
        this.peerPlayers.set(peerId, pid);
        this.sendAction?.(
          {
            type: 'joined_room',
            code: this.gameRoom.code,
            seat: existingSeat,
            token: msg.token,
            playerId: pid,
            room: this.gameRoom.getSnapshot(),
          },
          peerId
        );
        return;
      }
      this.peerPlayers.set(peerId, pid);
      const res = this.gameRoom.addPlayer({ id: pid, token: msg.token || randomId('tok'), name: msg.name });
      if (res.error) {
        this.sendAction?.({ type: 'error', code: 'ROOM_FULL', message: res.error }, peerId);
        return;
      }
      this.sendAction?.(
        {
          type: 'joined_room',
          code: this.gameRoom.code,
          seat: res.seat,
          token: msg.token,
          playerId: pid,
          room: this.gameRoom.getSnapshot(),
        },
        peerId
      );
      this._broadcastSnapshot();
      return;
    }

    const pid = this.peerPlayers.get(peerId);
    if (!pid) return;

    if (msg.type === 'set_ready') {
      const res = this.gameRoom.setReady(pid, msg.ready);
      if (!res.error) this._broadcastSnapshot({ started: Boolean(res.started) });
    } else if (msg.type === 'draw_edge' || msg.type === 'use_ability') {
      const res = this.gameRoom.handleMove(pid, {
        edgeId: msg.edgeId || msg.targetId,
        abilityId: msg.type === 'use_ability' ? msg.abilityId : msg.abilityId || null,
      });
      if (res.error) {
        this.sendAction?.({ type: 'error', code: 'MOVE_ERR', message: res.error }, peerId);
        return;
      }
      const pkt = { type: 'move_applied', room: this.gameRoom.getSnapshot(), events: res.events };
      this._emit('message', pkt);
      this.sendAction?.(pkt);
    } else if (msg.type === 'rematch_request') {
      const res = this.gameRoom.handleRematch(pid);
      if (!res.error) this._broadcastSnapshot({ started: Boolean(res.started) });
    } else if (msg.type === 'leave_room') {
      this.gameRoom.removePlayer(pid);
      this.peerPlayers.delete(peerId);
      this._broadcastSnapshot();
    }
  }

  async send(msg) {
    if (!msg) return;

    if (msg.type === 'create_room') {
      this._cleanupRoom();
      const { GameRoom } = await import('/server/GameRoom.js');
      const code = generateRoomCode();
      this.isHost = true;
      this.gameRoom = new GameRoom({
        code,
        mode: msg.mode,
        gridSize: msg.gridSize,
        timerSec: msg.timerSec,
        hostId: this.selfId,
      });
      const joined = this.gameRoom.addPlayer({ id: this.selfId, token: this.token, name: msg.name });
      try {
        await this._joinSignaling(code);
      } catch {
        this._cleanupRoom();
        this._emit('status', 'offline');
        this._emit('message', {
          type: 'error',
          code: 'SIGNAL_FAIL',
          message: 'Could not start online room. Check connection or play vs AI.',
        });
        return;
      }
      this._startHostSweep();
      this._emit('status', 'online');
      this._emit('message', {
        type: 'joined_room',
        code,
        seat: joined.seat,
        token: this.token,
        playerId: this.selfId,
        room: this.gameRoom.getSnapshot(),
      });
      return;
    }

    if (msg.type === 'join_room') {
      this._cleanupRoom();
      const code = normalizeRoomCode(msg.code);
      if (code.length < 4) {
        this._emit('message', { type: 'error', code: 'INVALID_CODE', message: 'Enter a valid 5-character room code.' });
        return;
      }
      this._emit('status', 'connecting');
      try {
        await this._joinSignaling(code);
      } catch {
        this._cleanupRoom();
        this._emit('status', 'offline');
        this._emit('message', {
          type: 'error',
          code: 'SIGNAL_FAIL',
          message: 'Could not reach room. Check connection or play vs AI.',
        });
        return;
      }

      this.pendingJoin = {
        code,
        name: msg.name,
        attempts: 0,
        retryTimer: setInterval(() => {
          if (!this.pendingJoin) return;
          this.pendingJoin.attempts += 1;
          this._sendJoinRequest();
        }, JOIN_RETRY_MS),
        timeoutTimer: setTimeout(() => {
          if (!this.pendingJoin) return;
          this._cleanupRoom();
          this._emit('status', 'ready');
          this._emit('message', {
            type: 'error',
            code: 'JOIN_TIMEOUT',
            message: `Could not reach room ${code}. Ask the host to keep their tab open and retry.`,
          });
        }, JOIN_TIMEOUT_MS),
      };
      this._sendJoinRequest();
      return;
    }

    if (msg.type === 'leave_room') {
      if (this.isHost && this.sendAction) {
        this.sendAction({
          type: 'room_closed',
          reason: 'host_closed',
          message: 'Host closed the room.',
        });
      } else if (!this.isHost && this.sendAction) {
        this.sendAction({ type: 'leave_room' });
      }
      this._cleanupRoom();
      this._emit('status', 'ready');
      return;
    }

    if (this.isHost && this.gameRoom) {
      if (msg.type === 'set_ready') {
        const res = this.gameRoom.setReady(this.selfId, msg.ready);
        if (!res.error) this._broadcastSnapshot({ started: Boolean(res.started) });
      } else if (msg.type === 'draw_edge' || msg.type === 'use_ability') {
        const res = this.gameRoom.handleMove(this.selfId, {
          edgeId: msg.edgeId || msg.targetId,
          abilityId: msg.type === 'use_ability' ? msg.abilityId : msg.abilityId || null,
        });
        if (res.error) {
          this._emit('message', { type: 'error', code: 'MOVE_ERR', message: res.error });
          return;
        }
        const pkt = { type: 'move_applied', room: this.gameRoom.getSnapshot(), events: res.events };
        this._emit('message', pkt);
        this.sendAction?.(pkt);
      } else if (msg.type === 'rematch_request') {
        const res = this.gameRoom.handleRematch(this.selfId);
        if (!res.error) this._broadcastSnapshot({ started: Boolean(res.started) });
      }
      return;
    }

    this.sendAction?.(msg);
  }

  close() {
    this._cleanupRoom();
  }
}

export function createTransport() {
  const params = new URLSearchParams(location.search);
  const forced = params.get('transport');
  const cfg = window.DOTS_NET?.transport || 'ws';
  const mode = forced === 'p2p' || forced === 'ws' ? forced : cfg;
  return mode === 'p2p' ? new P2pTransport() : new WsTransport();
}
