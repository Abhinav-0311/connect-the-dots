import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSquareGeometry, buildHexGeometry, getPerpendicularAdjacentEdges } from '../shared/boardMath.js';
import { createMatchState, applyMove, getLegalEdges } from '../shared/rules.js';
import { chooseBotMove } from '../shared/ai.js';
import { GameRoom } from '../server/GameRoom.js';
import { createGameServer } from '../server.js';
import { normalizeRoomCode } from '../public/js/transport.js';

test('square geometry produces canonical edge & cell counts', () => {
  const g5 = buildSquareGeometry(5);
  assert.equal(g5.dots.length, 36);
  assert.equal(g5.edges.length, 60);
  assert.equal(g5.cells.length, 25);

  const g6 = buildSquareGeometry(6);
  assert.equal(g6.dots.length, 49);
  assert.equal(g6.edges.length, 84);
  assert.equal(g6.cells.length, 36);

  const adj = getPerpendicularAdjacentEdges(g5, 'h:1:1');
  assert.ok(adj.length >= 2);
});

test('hex geometry shares edges canonically between adjacent cells', () => {
  const r2 = buildHexGeometry(2);
  assert.equal(r2.cells.length, 19);
  const sharedCount = r2.edges.filter((e) => e.cells.length === 2).length;
  assert.ok(sharedCount > 30, `expected >30 shared edges, got ${sharedCount}`);
  const uniqueIds = new Set(r2.edges.map((e) => e.id));
  assert.equal(uniqueIds.size, r2.edges.length);

  const r3 = buildHexGeometry(3);
  assert.equal(r3.cells.length, 37);
});

test('classic mode awards box claim and mandatory extra turn', () => {
  let state = createMatchState({ mode: 'classic', gridSize: 5, firstTurn: 0, timerSec: 0, seed: 42 });
  // Draw 3 sides of b:0:0
  let res = applyMove(state, { seat: 0, edgeId: 'h:0:0' });
  assert.equal(res.state.turn, 1);
  res = applyMove(res.state, { seat: 1, edgeId: 'h:1:0' });
  assert.equal(res.state.turn, 0);
  res = applyMove(res.state, { seat: 0, edgeId: 'v:0:0' });
  assert.equal(res.state.turn, 1);
  // Player 1 completes b:0:0 and keeps turn!
  res = applyMove(res.state, { seat: 1, edgeId: 'v:0:1' });
  assert.equal(res.error, undefined);
  assert.equal(res.state.cells['b:0:0'].owner, 1);
  assert.equal(res.state.players[1].score, 1);
  assert.equal(res.state.turn, 1);
  assert.ok(res.events.some((e) => e.type === 'extra_turn'));
});

test('power grid supports shield crack, EMP cut, double draw and bomb line', () => {
  const state = createMatchState({ mode: 'power_grid', gridSize: 5, firstTurn: 0, timerSec: 0, seed: 7 });
  // Confirm symmetric special nodes exist
  const x2Count = Object.values(state.cells).filter((c) => c.type === 'x2').length;
  const bombCount = Object.values(state.cells).filter((c) => c.type === 'bomb').length;
  const shieldCount = Object.values(state.edges).filter((e) => e.shield > 0).length;
  assert.ok(x2Count >= 2);
  assert.ok(bombCount >= 2);
  assert.ok(shieldCount >= 2);

  // Double draw keeps turn on first edge
  const r1 = applyMove(state, { seat: 0, edgeId: 'h:0:0', abilityId: 'doubleDraw' });
  assert.equal(r1.error, undefined);
  assert.equal(r1.state.turn, 0);
  assert.equal(r1.state.players[0].abilities.doubleDraw, 0);

  // EMP cut removes opponent's unlocked edge
  const r2 = applyMove(r1.state, { seat: 0, edgeId: 'h:0:1' });
  assert.equal(r2.state.turn, 1);
  const r3 = applyMove(r2.state, { seat: 1, edgeId: 'h:0:0', abilityId: 'empCut' });
  assert.equal(r3.error, undefined);
  assert.equal(r3.state.edges['h:0:0'].owner, null);
  assert.equal(r3.state.players[1].abilities.empCut, 0);

  // Bomb line consumes ability and emits bomb_line event
  const r4 = applyMove(r3.state, { seat: 0, edgeId: 'v:0:0', abilityId: 'bombLine' });
  assert.equal(r4.error, undefined);
  assert.ok(r4.events.some((e) => e.type === 'bomb_line'));
});

test('laser duel fires cross-lasers on box completion', () => {
  let state = createMatchState({ mode: 'laser_duel', gridSize: 5, firstTurn: 0, timerSec: 0, seed: 11 });
  state = applyMove(state, { seat: 0, edgeId: 'h:1:1' }).state;
  state = applyMove(state, { seat: 1, edgeId: 'h:2:1' }).state;
  state = applyMove(state, { seat: 0, edgeId: 'v:1:1' }).state;
  const res = applyMove(state, { seat: 1, edgeId: 'v:1:2' });
  assert.equal(res.error, undefined);
  assert.equal(res.state.cells['b:1:1'].owner, 1);
  assert.ok(res.events.some((e) => e.type === 'laser_fire'));
});

test('grid collapse pops cell and decrements refill deck', () => {
  let state = createMatchState({ mode: 'grid_collapse', gridSize: 5, firstTurn: 0, timerSec: 0, seed: 19 });
  const initialRefill = state.refillRemaining;
  state = applyMove(state, { seat: 0, edgeId: 'h:2:2' }).state;
  state = applyMove(state, { seat: 1, edgeId: 'h:3:2' }).state;
  state = applyMove(state, { seat: 0, edgeId: 'v:2:2' }).state;
  const res = applyMove(state, { seat: 1, edgeId: 'v:2:3' });
  assert.equal(res.error, undefined);
  assert.ok(res.events.some((e) => e.type === 'collapse_pop'));
  assert.ok(res.state.refillRemaining < initialRefill);
});

test('AI bot plays legal moves across all 5 modes', () => {
  const modes = ['classic', 'power_grid', 'hexa_link', 'grid_collapse', 'laser_duel'];
  for (const mode of modes) {
    let state = createMatchState({ mode, gridSize: mode === 'hexa_link' ? 2 : 5, timerSec: 0, seed: 99 });
    for (let step = 0; step < 12 && state.status === 'playing'; step++) {
      const move = chooseBotMove(state, step % 2 === 0 ? 'normal' : 'hard');
      assert.ok(move, `AI returned null move for ${mode}`);
      const res = applyMove(state, move);
      assert.equal(res.error, undefined, `AI illegal move in ${mode}: ${res.error}`);
      state = res.state;
    }
  }
});

test('GameRoom handles full lobby ready & turn enforcement', () => {
  const room = new GameRoom({ code: 'ABCDE', mode: 'classic', gridSize: 5, timerSec: 0 });
  const p0 = room.addPlayer({ id: 'p0', token: 't0', name: 'Alice' });
  const p1 = room.addPlayer({ id: 'p1', token: 't1', name: 'Bob' });
  assert.equal(p0.seat, 0);
  assert.equal(p1.seat, 1);

  room.setReady('p0', true);
  const startRes = room.setReady('p1', true);
  assert.equal(startRes.started, true);

  // Wrong player cannot move
  const bad = room.handleMove('p1', { edgeId: 'h:0:0' });
  assert.ok(bad.error);

  const ok = room.handleMove('p0', { edgeId: 'h:0:0' });
  assert.equal(ok.ok, true);
  assert.equal(ok.state.turn, 1);
});

test('normalizeRoomCode handles raw codes, hashes, whitespace, and invite URLs', () => {
  assert.equal(normalizeRoomCode('abcde'), 'ABCDE');
  assert.equal(normalizeRoomCode(' #jxa68 '), 'JXA68');
  assert.equal(normalizeRoomCode('https://connect-the-dots-slop.pages.dev/?room=k7m2p'), 'K7M2P');
  assert.equal(normalizeRoomCode('https://connect-the-dots-slop.pages.dev/?foo=1&room=Z9X4C'), 'Z9X4C');
});

test('HTTP server serves /api/health and static files cleanly', async () => {
  const { httpServer, close } = createGameServer({ reconnectGraceMs: 200 });
  await new Promise((r) => httpServer.listen(0, r));
  const { port } = httpServer.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    const html = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
    assert.ok(html.includes('Connect the Dots'));
    assert.ok(html.includes('https://slop-studios.vercel.app/#games'));
    assert.ok(html.includes('/assets/slop-logo.webp'));
    const netCfg = await fetch(`http://127.0.0.1:${port}/net-config.js`).then((r) => r.text());
    assert.ok(netCfg.includes("transport: 'ws'"));
  } finally {
    await close();
  }
});

test('GameRoom enforces turn timeout and forfeit on leave', () => {
  const room = new GameRoom({ code: 'TIMER', mode: 'classic', gridSize: 5, timerSec: 1 });
  room.addPlayer({ id: 'p0', token: 't0', name: 'One' });
  room.addPlayer({ id: 'p1', token: 't1', name: 'Two' });
  room.setReady('p0', true);
  room.setReady('p1', true);

  // Force deadline into the past
  room.state.turnDeadline = Date.now() - 500;
  const timedOut = room.checkTurnTimeout(Date.now());
  assert.ok(timedOut, 'expected timeout auto-move');
  assert.equal(timedOut.state.turnNumber, 2);

  // Leaving mid-match grants opponent forfeit win
  room.removePlayer('p0');
  assert.equal(room.state.status, 'finished');
  assert.equal(room.state.winner, 1);
  assert.equal(room.state.winReason, 'forfeit');
});

test('all 5 modes finish cleanly with deterministic simulation', () => {
  const modes = ['classic', 'power_grid', 'hexa_link', 'grid_collapse', 'laser_duel'];
  for (const mode of modes) {
    let state = createMatchState({ mode, gridSize: mode === 'hexa_link' ? 2 : 5, timerSec: 0, seed: 123 });
    let guard = 0;
    while (state.status === 'playing' && guard < 400) {
      const geom = mode === 'hexa_link' ? buildHexGeometry(2) : buildSquareGeometry(5);
      const legal = getLegalEdges(state, geom, state.turn);
      assert.ok(legal.length > 0, `no legal edges before finish in ${mode}`);
      const res = applyMove(state, { seat: state.turn, edgeId: legal[0] });
      assert.equal(res.error, undefined, `unexpected error in ${mode}: ${res.error}`);
      state = res.state;
      guard++;
    }
    assert.equal(state.status, 'finished', `${mode} did not finish within ${guard} moves`);
    assert.ok(state.winner === 0 || state.winner === 1 || state.winner === 'draw');
  }
});
