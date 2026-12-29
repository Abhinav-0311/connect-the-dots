import {
  DEFAULT_TURN_TIMER_SEC,
  MODE_MAP,
  sanitizeName,
  getPlayerInitial,
} from '../shared/constants.js';
import {
  createMatchState,
  applyMove,
  applyTimeoutMove,
} from '../shared/rules.js';

/**
 * Authoritative Dots & Boxes room engine.
 * Works identically inside Node.js WebSocket server AND inside browser host for WebRTC P2P.
 */
export class GameRoom {
  constructor(options = {}) {
    this.code = options.code || 'LOCAL';
    this.mode = MODE_MAP[options.mode] ? options.mode : 'classic';
    this.gridSize = Number(options.gridSize) || MODE_MAP[this.mode].defaultGrid;
    this.timerSec = Number.isFinite(options.timerSec) ? options.timerSec : DEFAULT_TURN_TIMER_SEC;
    this.hostId = options.hostId || null;
    this.seats = [null, null]; // [{ id, token, name, connected, ready }]
    this.rematchVotes = new Set();
    this.state = null;
    this.lastActivity = Date.now();
    this.firstTurnToggle = 0;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  getSeatByPlayerId(playerId) {
    return this.seats.findIndex((s) => s && s.id === playerId);
  }

  getPlayerCount() {
    return this.seats.filter(Boolean).length;
  }

  getConnectedCount() {
    return this.seats.filter((s) => s && s.connected).length;
  }

  isEmpty() {
    return this.getConnectedCount() === 0 && this.getPlayerCount() === 0;
  }

  addPlayer({ id, token, name }) {
    this.touch();
    const cleanName = sanitizeName(name);
    const existingSeat = this.getSeatByPlayerId(id);
    if (existingSeat !== -1) {
      this.seats[existingSeat].connected = true;
      this.seats[existingSeat].name = cleanName;
      if (this.state?.players[existingSeat]) {
        this.state.players[existingSeat].connected = true;
        this.state.players[existingSeat].name = cleanName;
        this.state.players[existingSeat].initial = getPlayerInitial(cleanName, existingSeat);
      }
      return { seat: existingSeat };
    }

    const emptySeat = this.seats.findIndex((s) => s === null);
    if (emptySeat === -1) {
      return { error: 'Room is full (2/2 players)' };
    }

    if (!this.hostId) this.hostId = id;
    this.seats[emptySeat] = {
      id,
      token,
      name: cleanName,
      connected: true,
      ready: false,
    };

    if (this.state) {
      this.state.players[emptySeat].id = id;
      this.state.players[emptySeat].name = cleanName;
      this.state.players[emptySeat].initial = getPlayerInitial(cleanName, emptySeat);
      this.state.players[emptySeat].connected = true;
    }

    return { seat: emptySeat };
  }

  rejoinPlayer(token) {
    this.touch();
    const seat = this.seats.findIndex((s) => s && s.token === token);
    if (seat === -1) return { error: 'Session expired or not found' };
    this.seats[seat].connected = true;
    if (this.state?.players[seat]) {
      this.state.players[seat].connected = true;
    }
    return { seat, playerId: this.seats[seat].id, name: this.seats[seat].name };
  }

  markDisconnected(playerId) {
    this.touch();
    const seat = this.getSeatByPlayerId(playerId);
    if (seat === -1) return;
    this.seats[seat].connected = false;
    if (this.state?.players[seat]) {
      this.state.players[seat].connected = false;
    }
  }

  removePlayer(playerId) {
    this.touch();
    const seat = this.getSeatByPlayerId(playerId);
    if (seat === -1) return;
    this.seats[seat] = null;
    if (this.hostId === playerId) {
      const remaining = this.seats.find(Boolean);
      this.hostId = remaining ? remaining.id : null;
    }
    if (this.state && this.state.status === 'playing') {
      // Opponent wins by forfeit if leaving mid-match
      const other = 1 - seat;
      if (this.seats[other]) {
        this.state.status = 'finished';
        this.state.winner = other;
        this.state.winReason = 'forfeit';
        this.state.turnDeadline = null;
      }
    }
  }

  updateSettings(playerId, { mode, gridSize, timerSec }) {
    if (this.state && this.state.status === 'playing') {
      return { error: 'Cannot change settings during active match' };
    }
    if (this.hostId && playerId !== this.hostId) {
      return { error: 'Only room host can change settings' };
    }
    this.touch();
    if (mode && MODE_MAP[mode]) {
      this.mode = mode;
      if (!gridSize) this.gridSize = MODE_MAP[mode].defaultGrid;
    }
    if (gridSize !== undefined) {
      this.gridSize = Number(gridSize);
    }
    if (timerSec !== undefined) {
      this.timerSec = Math.max(0, Math.min(120, Number(timerSec) || 0));
    }
    return { ok: true };
  }

  setReady(playerId, ready) {
    this.touch();
    const seat = this.getSeatByPlayerId(playerId);
    if (seat === -1) return { error: 'Not in room' };
    this.seats[seat].ready = Boolean(ready);
    if (this.state?.players[seat]) {
      this.state.players[seat].ready = Boolean(ready);
    }
    // Auto-start when both seats filled and both ready
    if (this.getPlayerCount() === 2 && this.seats.every((s) => s && s.ready)) {
      return this.startMatch();
    }
    return { ok: true, started: false };
  }

  startMatch() {
    this.touch();
    if (this.getPlayerCount() < 2) {
      return { error: 'Waiting for opponent to join' };
    }
    this.rematchVotes.clear();
    this.state = createMatchState({
      roomCode: this.code,
      mode: this.mode,
      gridSize: this.gridSize,
      timerSec: this.timerSec,
      firstTurn: this.firstTurnToggle % 2,
      status: 'playing',
      players: [
        { id: this.seats[0].id, name: this.seats[0].name },
        { id: this.seats[1].id, name: this.seats[1].name },
      ],
    });
    this.firstTurnToggle += 1;
    return { ok: true, started: true, state: this.state };
  }

  handleMove(playerId, action) {
    this.touch();
    if (!this.state || this.state.status !== 'playing') {
      return { error: 'No active match' };
    }
    const seat = this.getSeatByPlayerId(playerId);
    if (seat === -1) return { error: 'Not a player in this room' };
    const result = applyMove(this.state, {
      seat,
      edgeId: action.edgeId || action.targetId,
      abilityId: action.abilityId || null,
    });
    if (result.error) return { error: result.error };
    this.state = result.state;
    return { ok: true, state: this.state, events: result.events };
  }

  handleRematch(playerId) {
    this.touch();
    const seat = this.getSeatByPlayerId(playerId);
    if (seat === -1) return { error: 'Not in room' };
    this.rematchVotes.add(seat);
    if (this.rematchVotes.size >= 2 || this.getConnectedCount() < 2) {
      return this.startMatch();
    }
    return { ok: true, waitingForOpponent: true, rematchVotes: [...this.rematchVotes] };
  }

  checkTurnTimeout(now = Date.now()) {
    if (!this.state || this.state.status !== 'playing') return null;
    if (!this.state.turnDeadline || now < this.state.turnDeadline) return null;
    const result = applyTimeoutMove(this.state);
    this.state = result.state;
    this.touch();
    return { state: this.state, events: result.events };
  }

  getSnapshot() {
    return {
      code: this.code,
      mode: this.mode,
      gridSize: this.gridSize,
      timerSec: this.timerSec,
      hostId: this.hostId,
      seats: this.seats.map((s, idx) =>
        s
          ? {
              seat: idx,
              id: s.id,
              name: s.name,
              initial: getPlayerInitial(s.name, idx),
              connected: s.connected,
              ready: s.ready,
            }
          : null
      ),
      rematchVotes: [...this.rematchVotes],
      state: this.state,
    };
  }
}
