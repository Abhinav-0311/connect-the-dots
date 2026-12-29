import { buildGeometry, findNearestEdge } from '/shared/boardMath.js';
import { getCompletableCellsForEdge } from '/shared/rules.js';

export class BoardRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.state = null;
    this.geometry = null;
    this.hoveredEdgeId = null;
    this.localSeat = 0; // null in local pass-and-play (means active player)
    this.armedAbility = null;

    // Viewport transform cache
    this.width = 500;
    this.height = 500;
    this.scale = 60;
    this.offsetX = 40;
    this.offsetY = 40;

    // Visual effects queues
    this.particles = [];
    this.popups = [];
    this.beams = [];
    this.shockwaves = [];
    this.arcs = [];
    this.edgeFlash = new Map(); // edgeId -> timestamp
    this.cellPop = new Map(); // cellId -> timestamp
    this.lastMoveEdgeId = null;
    this.shakeTime = 0;
    this.shakeMag = 0;
    this.lastFrame = performance.now();
    this.rafId = null;

    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  start() {
    if (this.rafId) return;
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this._updateVfx(dt);
      this.render(now);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  setState(state, armedAbility = null) {
    this.state = state;
    this.armedAbility = armedAbility;
    if (state) {
      this.geometry = buildGeometry(state.mode, state.gridSize);
      this.resize();
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!this.geometry) return;
    const b = this.geometry.bounds;
    const isCompact = rect.width < 480;
    const pad = isCompact
      ? Math.max(18, Math.min(rect.width, rect.height) * 0.048)
      : Math.max(24, Math.min(rect.width, rect.height) * 0.065);
    const availW = Math.max(140, rect.width - pad * 2);
    const availH = Math.max(140, rect.height - pad * 2);
    this.scale = Math.min(availW / b.width, availH / b.height);
    const drawnW = b.width * this.scale;
    const drawnH = b.height * this.scale;
    this.offsetX = (rect.width - drawnW) / 2 - b.minX * this.scale;
    this.offsetY = (rect.height - drawnH) / 2 - b.minY * this.scale;
  }

  toScreen(x, y) {
    return {
      x: this.offsetX + x * this.scale,
      y: this.offsetY + y * this.scale,
    };
  }

  pickEdge(clientX, clientY) {
    if (!this.geometry || !this.state) return null;
    const rect = this.canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const maxDist = Math.max(18, this.scale * 0.36);
    const edge = findNearestEdge(this.geometry, px, py, (x, y) => this.toScreen(x, y), maxDist);
    return edge ? edge.id : null;
  }

  getPalette() {
    const isLight = document.documentElement.dataset.theme === 'light';
    return {
      isLight,
      tray: isLight ? '#ECE8DF' : '#212328',
      trayBorder: isLight ? '#D7D1C5' : '#32353D',
      gridIdle: isLight ? 'rgba(22, 23, 26, 0.15)' : 'rgba(255, 255, 255, 0.14)',
      dot: isLight ? '#1F2229' : '#E5E7EB',
      dotRing: isLight ? '#FFFFFF' : '#1A1B1E',
      p0: isLight ? '#0284C7' : '#38BDF8',
      p1: isLight ? '#EA580C' : '#FF5722',
      p0Fill: isLight ? 'rgba(2, 132, 199, 0.18)' : 'rgba(56, 189, 248, 0.22)',
      p1Fill: isLight ? 'rgba(234, 88, 12, 0.18)' : 'rgba(255, 87, 34, 0.22)',
      amber: '#F59E0B',
      purple: '#A855F7',
      green: '#22C55E',
      red: '#EF4444',
      ink: isLight ? '#16171A' : '#F5F4F0',
    };
  }

  triggerEvents(events = []) {
    if (!this.geometry) return;
    const now = performance.now();
    const pal = this.getPalette();

    for (const ev of events) {
      const seatColor = ev.seat === 0 ? pal.p0 : pal.p1;
      if (ev.type === 'draw_edge' || ev.type === 'laser_capture' || ev.type === 'laser_hijack') {
        if (ev.type === 'draw_edge') this.lastMoveEdgeId = ev.edgeId;
        this.edgeFlash.set(ev.edgeId, now);
        const eg = this.geometry.edgeMap[ev.edgeId];
        if (eg) {
          const mid = this.toScreen((eg.x1 + eg.x2) / 2, (eg.y1 + eg.y2) / 2);
          this._spawnBurst(mid.x, mid.y, seatColor, ev.type === 'laser_hijack' ? 14 : 6);
        }
      } else if (ev.type === 'cell_claim') {
        this.cellPop.set(ev.cellId, now);
        const cg = this.geometry.cellMap[ev.cellId];
        if (cg) {
          const p = this.toScreen(cg.centerX, cg.centerY);
          this._spawnBurst(p.x, p.y, ev.value > 1 ? pal.amber : seatColor, ev.value > 1 ? 20 : 12);
          this.popups.push({
            x: p.x,
            y: p.y - 8,
            text: ev.value > 1 ? `+${ev.value} PTS!` : '+1',
            color: ev.value > 1 ? pal.amber : seatColor,
            life: 0.9,
            maxLife: 0.9,
          });
        }
      } else if (ev.type === 'chain_surge') {
        const cg = this.geometry.cellMap[ev.cellId];
        if (cg) {
          const p = this.toScreen(cg.centerX, cg.centerY);
          this.popups.push({
            x: p.x,
            y: p.y - 26,
            text: `SURGE +${ev.bonus}!`,
            color: pal.purple,
            life: 1.05,
            maxLife: 1.05,
          });
        }
      } else if (ev.type === 'bomb_blast' || ev.type === 'bomb_line') {
        let bx = this.width / 2;
        let by = this.height / 2;
        if (ev.cellId && this.geometry.cellMap[ev.cellId]) {
          const c = this.geometry.cellMap[ev.cellId];
          const sp = this.toScreen(c.centerX, c.centerY);
          bx = sp.x;
          by = sp.y;
        } else if (ev.edgeId && this.geometry.edgeMap[ev.edgeId]) {
          const e = this.geometry.edgeMap[ev.edgeId];
          const sp = this.toScreen((e.x1 + e.x2) / 2, (e.y1 + e.y2) / 2);
          bx = sp.x;
          by = sp.y;
        }
        this.shockwaves.push({ x: bx, y: by, r: 8, maxR: this.scale * 1.45, color: pal.orange || '#FF5722', life: 0.45, maxLife: 0.45 });
        this._spawnBurst(bx, by, pal.amber, 24);
        this._spawnBurst(bx, by, pal.red, 16);
        this._addShake(0.26, 7);
      } else if (ev.type === 'emp_cut') {
        const eg = this.geometry.edgeMap[ev.edgeId];
        if (eg) {
          const mid = this.toScreen((eg.x1 + eg.x2) / 2, (eg.y1 + eg.y2) / 2);
          this.shockwaves.push({ x: mid.x, y: mid.y, r: 6, maxR: this.scale * 0.9, color: pal.p0, life: 0.35, maxLife: 0.35 });
          this._spawnBurst(mid.x, mid.y, pal.p0, 16);
          this.popups.push({ x: mid.x, y: mid.y - 10, text: 'EMP CUT', color: pal.p0, life: 0.85, maxLife: 0.85 });
        }
      } else if (ev.type === 'shield_crack') {
        const eg = this.geometry.edgeMap[ev.edgeId];
        if (eg) {
          const mid = this.toScreen((eg.x1 + eg.x2) / 2, (eg.y1 + eg.y2) / 2);
          this._spawnBurst(mid.x, mid.y, pal.amber, 12);
          this.popups.push({ x: mid.x, y: mid.y - 10, text: 'CRACK!', color: pal.amber, life: 0.75, maxLife: 0.75 });
        }
      } else if (ev.type === 'laser_fire' && ev.beams) {
        const oc = this.geometry.cellMap[ev.cellId];
        if (oc) {
          const from = this.toScreen(oc.centerX, oc.centerY);
          for (const beam of ev.beams) {
            const to = this.toScreen(beam.toX, beam.toY);
            this.beams.push({ x1: from.x, y1: from.y, x2: to.x, y2: to.y, color: seatColor, life: 0.42, maxLife: 0.42 });
          }
          this._addShake(0.18, 4.5);
        }
      } else if (ev.type === 'portal_jump') {
        const d1 = this.geometry.dotMap[ev.fromDot];
        const d2 = this.geometry.dotMap[ev.toDot];
        if (d1 && d2) {
          const p1 = this.toScreen(d1.x, d1.y);
          const p2 = this.toScreen(d2.x, d2.y);
          this.arcs.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, color: pal.purple, life: 0.75, maxLife: 0.75 });
        }
      } else if (ev.type === 'collapse_pop') {
        this._addShake(0.16, 4);
      }
    }
  }

  _addShake(duration, mag) {
    if (this.reducedMotion) return;
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeMag = Math.max(this.shakeMag, mag);
  }

  _spawnBurst(x, y, color, count) {
    if (this.reducedMotion) return;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = 45 + Math.random() * 140;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 2 + Math.random() * 2.8,
        color,
        life: 0.38 + Math.random() * 0.25,
        maxLife: 0.63,
      });
    }
  }

  _updateVfx(dt) {
    if (this.shakeTime > 0) this.shakeTime = Math.max(0, this.shakeTime - dt);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
    }

    for (let i = this.popups.length - 1; i >= 0; i--) {
      const pop = this.popups[i];
      pop.life -= dt;
      pop.y -= 28 * dt;
      if (pop.life <= 0) this.popups.splice(i, 1);
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      const t = 1 - sw.life / sw.maxLife;
      sw.r = 8 + (sw.maxR - 8) * (1 - Math.pow(1 - t, 2.5));
      if (sw.life <= 0) this.shockwaves.splice(i, 1);
    }

    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].life -= dt;
      if (this.beams[i].life <= 0) this.beams.splice(i, 1);
    }

    for (let i = this.arcs.length - 1; i >= 0; i--) {
      this.arcs[i].life -= dt;
      if (this.arcs[i].life <= 0) this.arcs.splice(i, 1);
    }
  }

  render(now = performance.now()) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.state || !this.geometry) return;

    const pal = this.getPalette();
    ctx.save();

    if (this.shakeTime > 0 && !this.reducedMotion) {
      const s = this.shakeMag * (this.shakeTime / 0.25);
      ctx.translate((Math.random() - 0.5) * s * 2, (Math.random() - 0.5) * s * 2);
    }

    // 1. Subtle board tray card behind grid
    const b = this.geometry.bounds;
    const tl = this.toScreen(b.minX, b.minY);
    const br = this.toScreen(b.maxX, b.maxY);
    const maxPadX = Math.max(10, Math.min(tl.x, this.width - br.x) - 2);
    const maxPadY = Math.max(10, Math.min(tl.y, this.height - br.y) - 2);
    const pad = Math.max(12, Math.min(maxPadX, maxPadY, this.scale * 0.34));
    this._roundRect(ctx, tl.x - pad, tl.y - pad, br.x - tl.x + pad * 2, br.y - tl.y + pad * 2, 16);
    ctx.fillStyle = pal.tray;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = pal.trayBorder;
    ctx.stroke();

    // 2. Cells (fills + special icons + claimed initial badge)
    for (const cg of this.geometry.cells) {
      const cs = this.state.cells[cg.id];
      if (!cs) continue;
      this._drawCell(ctx, cg, cs, pal, now);
    }

    // 3. Unclaimed hairline edges
    for (const eg of this.geometry.edges) {
      const es = this.state.edges[eg.id];
      if (!es || es.collapsed || es.owner !== null) continue;
      this._drawUnclaimedEdge(ctx, eg, es, pal);
    }

    // 4. Hovered edge preview
    if (this.hoveredEdgeId && this.state.status === 'playing') {
      const eg = this.geometry.edgeMap[this.hoveredEdgeId];
      const es = this.state.edges[this.hoveredEdgeId];
      if (eg && es && !es.collapsed) {
        this._drawHoverEdge(ctx, eg, es, pal);
      }
    }

    // 5. Claimed edges (glowing player color + lock highlight)
    for (const eg of this.geometry.edges) {
      const es = this.state.edges[eg.id];
      if (!es || es.collapsed || es.owner === null) continue;
      this._drawClaimedEdge(ctx, eg, es, pal, now);
    }

    // 6. Portal links on Hexa-Link
    if (this.state.portalPairs) {
      for (const pair of this.state.portalPairs) {
        if (pair.used) continue;
        const d1 = this.geometry.dotMap[pair.dots[0]];
        const d2 = this.geometry.dotMap[pair.dots[1]];
        if (!d1 || !d2) continue;
        const p1 = this.toScreen(d1.x, d1.y);
        const p2 = this.toScreen(d2.x, d2.y);
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = pair.color;
        ctx.globalAlpha = 0.25 + 0.1 * Math.sin(now / 300);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 7. Dots
    const dotRadius = Math.max(4.5, Math.min(7.5, this.scale * 0.088));
    const portalDotColors = new Map();
    if (this.state.portalPairs) {
      for (const pair of this.state.portalPairs) {
        if (pair.used) continue;
        for (const did of pair.dots) portalDotColors.set(did, pair.color);
      }
    }

    for (const d of this.geometry.dots) {
      const p = this.toScreen(d.x, d.y);
      const pColor = portalDotColors.get(d.id);
      if (pColor) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotRadius + 4 + Math.sin(now / 260) * 1.5, 0, Math.PI * 2);
        ctx.strokeStyle = pColor;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.7;
        ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = pColor || pal.dot;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pal.dotRing;
      ctx.stroke();
    }

    // 8. VFX: beams, arcs, shockwaves, particles, floating popups
    for (const beam of this.beams) {
      const a = Math.max(0, beam.life / beam.maxLife);
      ctx.save();
      ctx.strokeStyle = beam.color;
      ctx.lineWidth = 9 * a;
      ctx.globalAlpha = a * 0.55;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(beam.x1, beam.y1);
      ctx.lineTo(beam.x2, beam.y2);
      ctx.stroke();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.5 * a;
      ctx.globalAlpha = a;
      ctx.stroke();
      ctx.restore();
    }

    for (const arc of this.arcs) {
      const a = Math.max(0, arc.life / arc.maxLife);
      ctx.save();
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = 4 * a;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.moveTo(arc.x1, arc.y1);
      ctx.quadraticCurveTo((arc.x1 + arc.x2) / 2, Math.min(arc.y1, arc.y2) - 42, arc.x2, arc.y2);
      ctx.stroke();
      ctx.restore();
    }

    for (const sw of this.shockwaves) {
      const a = Math.max(0, sw.life / sw.maxLife);
      ctx.save();
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 3.5 * a;
      ctx.globalAlpha = a * 0.85;
      ctx.stroke();
      ctx.restore();
    }

    for (const pt of this.particles) {
      const a = Math.max(0, pt.life / pt.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r * a + 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const pop of this.popups) {
      const a = Math.max(0, pop.life / pop.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = `700 ${Math.max(12, Math.round(this.scale * 0.21))}px "Instrument Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawCell(ctx, cg, cs, pal, now) {
    const pts = cg.dotIds.map((did) => {
      const d = this.geometry.dotMap[did];
      return this.toScreen(d.x, d.y);
    });
    const center = this.toScreen(cg.centerX, cg.centerY);

    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();

    if (cs.collapsed) {
      ctx.fillStyle = pal.isLight ? 'rgba(0,0,0,0.06)' : 'rgba(0,0,0,0.35)';
      ctx.fill();
      ctx.restore();
      return;
    }

    const popTime = this.cellPop.get(cg.id);
    const popProgress = popTime ? Math.min(1, (now - popTime) / 260) : 1;
    const scaleAnim = popProgress < 1 ? 0.65 + 0.35 * (1 - Math.pow(1 - popProgress, 3)) : 1;

    if (cs.owner !== null) {
      ctx.fillStyle = cs.owner === 0 ? pal.p0Fill : pal.p1Fill;
      ctx.fill();

      // Player circular initial badge (matches GDD Figure 2!)
      const badgeR = Math.max(11, this.scale * 0.22) * scaleAnim;
      const col = cs.owner === 0 ? pal.p0 : pal.p1;
      ctx.beginPath();
      ctx.arc(center.x, center.y, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = pal.isLight ? '#FFFFFF' : '#1E2025';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = col;
      ctx.stroke();

      const initial = this.state.players[cs.owner]?.isBot
        ? 'AI'
        : this.state.players[cs.owner]?.initial || (cs.owner === 0 ? 'B' : 'K');
      ctx.font = `700 ${Math.max(11, Math.round(badgeR * 1.1))}px "Instrument Sans", sans-serif`;
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initial, center.x, center.y + 0.5);
    } else if (cs.type === 'x2') {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.fill();
      // Amber star/multiplier badge
      const r = Math.max(11, this.scale * 0.2);
      ctx.beginPath();
      ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
      ctx.fill();
      ctx.strokeStyle = pal.amber;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = `700 ${Math.max(10, Math.round(r * 0.92))}px "Instrument Sans", sans-serif`;
      ctx.fillStyle = pal.amber;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('x2', center.x, center.y + 0.5);
    } else if (cs.type === 'bomb') {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
      ctx.fill();
      const r = Math.max(10, this.scale * 0.19);
      ctx.beginPath();
      ctx.moveTo(center.x, center.y - r);
      ctx.lineTo(center.x + r, center.y + r * 0.78);
      ctx.lineTo(center.x - r, center.y + r * 0.78);
      ctx.closePath();
      ctx.fillStyle = 'rgba(239, 68, 68, 0.26)';
      ctx.fill();
      ctx.strokeStyle = pal.red;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = `700 ${Math.max(10, Math.round(r * 1.05))}px "Instrument Sans", sans-serif`;
      ctx.fillStyle = pal.red;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', center.x, center.y + r * 0.22);
    }

    ctx.restore();
  }

  _drawUnclaimedEdge(ctx, eg, es, pal) {
    const p1 = this.toScreen(eg.x1, eg.y1);
    const p2 = this.toScreen(eg.x2, eg.y2);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);

    if (es.shield > 0) {
      ctx.strokeStyle = pal.amber;
      ctx.lineWidth = 4;
      ctx.setLineDash([7, 4]);
      ctx.stroke();
    } else if (es.wild) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 5]);
      ctx.stroke();
    } else {
      ctx.strokeStyle = pal.gridIdle;
      ctx.lineWidth = 1.75;
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHoverEdge(ctx, eg, es, pal) {
    const isEmp = this.armedAbility === 'empCut';
    const isBomb = this.armedAbility === 'bombLine';
    if (isEmp && (es.owner !== 1 - this.state.turn || es.locked)) return;
    if (!isEmp && es.owner !== null) return;

    const p1 = this.toScreen(eg.x1, eg.y1);
    const p2 = this.toScreen(eg.x2, eg.y2);
    const activeColor = isEmp ? pal.purple : isBomb ? pal.red : this.state.turn === 0 ? pal.p0 : pal.p1;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = activeColor;
    ctx.lineWidth = isEmp ? 6 : 5;
    ctx.lineCap = 'round';
    ctx.setLineDash([6, 6]);
    ctx.globalAlpha = 0.85;
    ctx.stroke();

    // Show +1 / +2 preview pill if this edge completes a box
    if (!isEmp && es.shield === 0) {
      const completable = getCompletableCellsForEdge(this.state, this.geometry, eg.id);
      if (completable.length > 0) {
        const pts = completable.reduce((sum, cid) => sum + (this.state.cells[cid]?.value || 1), 0);
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        ctx.setLineDash([]);
        ctx.fillStyle = activeColor;
        ctx.font = '700 11px "Instrument Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`+${pts} ★`, mx, my - 8);
      }
    }
    ctx.restore();
  }

  _drawClaimedEdge(ctx, eg, es, pal, now) {
    const p1 = this.toScreen(eg.x1, eg.y1);
    const p2 = this.toScreen(eg.x2, eg.y2);
    const col = es.owner === 0 ? pal.p0 : pal.p1;
    const flashT = this.edgeFlash.get(eg.id);
    const isFresh = flashT && now - flashT < 240;

    ctx.save();
    ctx.lineCap = 'round';

    // Outer neon glow
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = col;
    ctx.lineWidth = isFresh ? 11 : es.locked ? 8.5 : 6.5;
    ctx.globalAlpha = pal.isLight ? 0.25 : 0.32;
    ctx.stroke();

    // Solid core line
    ctx.globalAlpha = 1;
    ctx.lineWidth = es.locked ? 4.8 : 4.2;
    ctx.strokeStyle = col;
    ctx.stroke();

    // Locked Laser Duel crisp inner stripe or last-move indicator
    if (es.locked) {
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.85;
      ctx.stroke();
    } else if (this.lastMoveEdgeId === eg.id) {
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#FFFFFF';
      ctx.globalAlpha = 0.72;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
    }

    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
