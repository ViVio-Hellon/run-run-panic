/*
 * DODGE CHAOS - フォークリフト運搬（FORKLIFT モード）の描画
 *
 * 床（置き場・棚・柱・出荷口）、置き場のコイル、フォークリフト、カーソルの案内、
 * 速さのメーターを描く。状態は forklift-mode.js が持ち、ここは読み取るだけ。
 *
 *   ・運んでいる間は、フォークの先の周りに緑の輪を出す。カーソルを輪の中に置くと
 *     適正速度になる（フォークの先からカーソルが遠いほど速く走るため）
 *   ・車体の下に速さのメーター（青=遅い / 緑=適正 / 赤=速い）と、
 *     荷崩れ・納期の2本のメーターを出す
 *   ・事故が起きたら、床の上部に区分（課内処理・微小災害・重大ヒヤリ・運搬事故）を帯で知らせる
 *
 * shadowBlur は使わない（GPU の無い PC でも軽く動くようにするため）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;
  var FONT = "'Segoe UI', 'Hiragino Kaku Gothic ProN', 'Meiryo', system-ui, sans-serif";

  function ForkliftRenderer(config, coilRenderer) {
    this.config = config;
    this.coils = coilRenderer;
    this.reducedMotion = false;
    this.coil = { x: 0, y: 0, r: 10, palette: 'ally', angle: 0, vx: 0, vy: 0 };
  }

  function label(ctx, text, x, y, rgb, size, alpha) {
    ctx.font = '800 ' + (size || 12) + 'px ' + FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = U.rgba(rgb, alpha === undefined ? 1 : alpha);
    ctx.fillText(text, x, y);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  ForkliftRenderer.prototype.draw = function (ctx, fork, clock) {
    var L = fork.layout();
    this.drawFloor(ctx, fork, L, clock);
    this.drawZones(ctx, fork, L);
    this.drawWaitingCoils(ctx, fork, L);
    this.drawGuide(ctx, fork, L);
    this.drawTruck(ctx, fork, L, clock);
    this.drawGauge(ctx, fork, L);
  };

  // ---------------------------------------------------------------------
  // 床
  // ---------------------------------------------------------------------
  ForkliftRenderer.prototype.drawFloor = function (ctx, fork, L, clock) {
    var c = this.config.colors;
    var f = L.floor;
    ctx.strokeStyle = 'rgba(120,140,190,0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(f.x + 0.5, f.y + 0.5, f.w - 1, f.h - 1);

    // 置き場
    var y = L.yard;
    ctx.fillStyle = 'rgba(90,170,255,0.07)';
    ctx.fillRect(y.x, y.y, y.w, y.h);
    ctx.strokeStyle = 'rgba(90,170,255,0.4)';
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(y.x + y.w + 0.5, y.y);
    ctx.lineTo(y.x + y.w + 0.5, y.y + y.h);
    ctx.stroke();
    ctx.setLineDash([]);
    label(ctx, '置き場', y.x + y.w / 2, y.y + 12, [150, 190, 255], 12);
    for (var i = 0; i < L.slots.length; i++) {
      var sp = L.slots[i];
      ctx.strokeStyle = 'rgba(90,170,255,0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, L.coilR + 6, 0, TAU);
      ctx.stroke();
    }

    // 棚と柱
    for (var k = 0; k < L.racks.length; k++) {
      var r = L.racks[k];
      ctx.fillStyle = '#121a3a';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = U.rgba(c.rack, 0.75);
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      // 棚板
      ctx.strokeStyle = U.rgba(c.rack, 0.3);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var sy = r.y + 14; sy < r.y + r.h - 4; sy += 14) {
        ctx.moveTo(r.x + 3, sy + 0.5);
        ctx.lineTo(r.x + r.w - 3, sy + 0.5);
      }
      ctx.stroke();
    }
    for (var p = 0; p < L.pillars.length; p++) {
      var pl = L.pillars[p];
      ctx.fillStyle = '#1a2042';
      ctx.beginPath();
      ctx.arc(pl.x, pl.y, pl.r, 0, TAU);
      ctx.fill();
      // 黄と黒の注意の縞
      ctx.lineWidth = 4;
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(255,214,60,0.85)';
      ctx.stroke();
      ctx.setLineDash([]);
    }

    this.drawHazard(ctx, fork, L, clock);

    // 出荷口
    for (var d = 0; d < L.docks.length; d++) {
      var dk = L.docks[d];
      if (d === L.special) {
        this.drawSpecialDock(ctx, fork, dk, clock);
        continue;
      }
      var on = fork.target === d;
      var pulse = on && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(clock * 5) : 1;
      ctx.fillStyle = on ? U.rgba(c.dock, 0.12 + 0.1 * pulse) : 'rgba(120,140,190,0.06)';
      ctx.fillRect(dk.x, dk.y, dk.w, dk.h);
      ctx.strokeStyle = on ? U.rgba(c.dock, 0.6 + 0.4 * pulse) : 'rgba(120,140,190,0.35)';
      ctx.lineWidth = on ? 3 : 1.5;
      ctx.strokeRect(dk.x + 1, dk.y + 1, dk.w - 2, dk.h - 2);
      label(ctx, on ? '出荷' : '出荷口', dk.cx, dk.cy, on ? c.dock : [150, 165, 200], on ? 14 : 11, on ? 1 : 0.7);
    }
  };

  // 狭所エリア（床の色・注意の縞の縁・荷の山・柵）
  ForkliftRenderer.prototype.drawHazard = function (ctx, fork, L) {
    var z = L.hazard;
    if (!z) return;
    var c = this.config.colors;
    ctx.fillStyle = U.rgba(c.special, 0.06);
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = U.rgba(c.special, 0.45);
    ctx.strokeRect(z.x + 1, z.y + 1, z.w - 2, z.h - 2);
    ctx.setLineDash([]);
    // 名前は柵の下（エリアの中は荷の山とフォークリフトで隠れやすいため）
    var fy = L.fences.length ? L.fences[0].y + L.fences[0].h : z.y + z.h;
    label(ctx, '↑ 狭所エリア　高得点×' + this.config.specialMultiplier + '（中は減速OK）', z.x + 120, fy + 13, c.special, 11, 0.9);

    // 荷の山（パレットに積んだ箱）
    for (var i = 0; i < L.stacks.length; i++) {
      var k = L.stacks[i];
      ctx.fillStyle = '#2a1d10';
      ctx.fillRect(k.x, k.y, k.w, k.h);
      ctx.strokeStyle = 'rgba(255,170,90,0.75)';
      ctx.lineWidth = 2;
      ctx.strokeRect(k.x + 1, k.y + 1, k.w - 2, k.h - 2);
      ctx.strokeStyle = 'rgba(255,170,90,0.3)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var sy = k.y + 12; sy < k.y + k.h - 3; sy += 12) {
        ctx.moveTo(k.x + 3, sy + 0.5);
        ctx.lineTo(k.x + k.w - 3, sy + 0.5);
      }
      ctx.moveTo(k.x + k.w / 2 + 0.5, k.y + 3);
      ctx.lineTo(k.x + k.w / 2 + 0.5, k.y + k.h - 3);
      ctx.stroke();
    }
    // 柵（黄と黒の縞）
    for (var f = 0; f < L.fences.length; f++) {
      var fe = L.fences[f];
      ctx.fillStyle = '#1b1b1b';
      ctx.fillRect(fe.x, fe.y, fe.w, fe.h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(fe.x, fe.y, fe.w, fe.h);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255,214,60,0.9)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (var sx = fe.x - fe.h; sx < fe.x + fe.w + fe.h; sx += 12) {
        ctx.moveTo(sx, fe.y + fe.h);
        ctx.lineTo(sx + fe.h, fe.y);
      }
      ctx.stroke();
      ctx.restore();
    }
  };

  // 高得点の出荷口（いつでも受け付ける）
  ForkliftRenderer.prototype.drawSpecialDock = function (ctx, fork, dk, clock) {
    var c = this.config.colors;
    var carrying = !!fork.load;
    var pulse = carrying && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(clock * 4) : 0.6;
    ctx.fillStyle = U.rgba(c.special, 0.08 + 0.1 * pulse);
    ctx.fillRect(dk.x, dk.y, dk.w, dk.h);
    ctx.strokeStyle = U.rgba(c.special, carrying ? 0.6 + 0.4 * pulse : 0.55);
    ctx.lineWidth = carrying ? 3 : 2;
    ctx.strokeRect(dk.x + 1, dk.y + 1, dk.w - 2, dk.h - 2);
    label(ctx, '高得点', dk.cx, dk.cy - 9, c.special, 14);
    label(ctx, '×' + this.config.specialMultiplier, dk.cx, dk.cy + 10, [255, 255, 255], 13);
  };

  // ゆっくりでよい範囲
  ForkliftRenderer.prototype.drawZones = function (ctx, fork, L) {
    if (!fork.load) return;
    var c = this.config.colors;
    ctx.setLineDash([5, 7]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = U.rgba(c.slow, 0.35);
    if (fork.target >= 0) {
      var d = L.docks[fork.target];
      ctx.beginPath();
      ctx.arc(d.cx, d.cy, L.zone + d.w / 2, Math.PI * 0.5, Math.PI * 1.5);
      ctx.stroke();
      label(ctx, '減速OK', d.cx - L.zone - d.w / 2 + 30, d.cy, c.slow, 11, 0.8);
    }
    ctx.setLineDash([]);
  };

  ForkliftRenderer.prototype.drawWaitingCoils = function (ctx, fork, L) {
    var coil = this.coil;
    coil.r = L.coilR;
    coil.palette = 'ally';
    for (var i = 0; i < fork.coils.length; i++) {
      var co = fork.coils[i];
      if (co.refill > 0) continue;
      var sp = L.slots[co.slot];
      coil.x = sp.x;
      coil.y = sp.y;
      coil.angle = co.angle;
      this.coils.drawBody(ctx, coil);
      label(ctx, co.weight.toFixed(1) + 't', sp.x, sp.y + L.coilR + 12, [200, 215, 240], 11);
    }
  };

  // カーソルの案内。運んでいる間は、適正速度になる距離を緑の輪で示す
  ForkliftRenderer.prototype.drawGuide = function (ctx, fork, L) {
    var g = fork.game;
    var t = fork.truck;
    var c = this.config.colors;
    if (g.state !== 'playing' || !g.pointer.known) return;
    var nose = fork.nosePoint(L);
    if (fork.load) {
      var rMin = fork.distanceFor(fork.load.band.min, L);
      var rMax = fork.distanceFor(fork.load.band.max, L);
      ctx.beginPath();
      ctx.arc(nose.x, nose.y, rMax, 0, TAU);
      ctx.arc(nose.x, nose.y, rMin, 0, TAU, true);
      ctx.fillStyle = U.rgba(c.green, 0.08);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = U.rgba(c.green, 0.55);
      ctx.beginPath();
      ctx.arc(nose.x, nose.y, rMin, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(nose.x, nose.y, rMax, 0, TAU);
      ctx.stroke();
    }
    // フォークの先からカーソルへの線（その距離で出る速さの色）
    var p = g.pointer;
    var dist = Math.hypot(p.x - nose.x, p.y - nose.y);
    var rgb = [200, 215, 240];
    if (fork.load) {
      if (dist > fork.distanceFor(fork.load.band.max, L)) rgb = c.fast;
      else if (dist < fork.distanceFor(fork.load.band.min, L)) rgb = c.slow;
      else rgb = c.green;
    }
    ctx.setLineDash([3, 6]);
    ctx.strokeStyle = U.rgba(rgb, 0.6);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(nose.x, nose.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  // ---------------------------------------------------------------------
  // フォークリフト（上から見た形。前にフォーク、後ろにカウンターウェイト）
  // ---------------------------------------------------------------------
  ForkliftRenderer.prototype.drawTruck = function (ctx, fork, L, clock) {
    var cfg = this.config;
    var c = cfg.colors;
    var t = fork.truck;
    var s = L.s;
    var len = cfg.bodyLength * s;
    var wid = cfg.bodyWidth * s;
    var fl = cfg.forkLength * s;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(t.heading);

    // 影
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(ctx, -len / 2 + 3, -wid / 2 + 4, len, wid, 6 * s);
    ctx.fill();

    // フォーク（2本）
    var forkY = wid * 0.24;
    ctx.fillStyle = '#c9d2e6';
    ctx.fillRect(len / 2, -forkY - 2.5 * s, fl, 5 * s);
    ctx.fillRect(len / 2, forkY - 2.5 * s, fl, 5 * s);
    // マスト
    ctx.fillStyle = '#3a4466';
    ctx.fillRect(len / 2 - 5 * s, -wid / 2 - 2 * s, 7 * s, wid + 4 * s);

    // タイヤ
    ctx.fillStyle = '#0b0e1c';
    var tw = 12 * s;
    var th = 6 * s;
    ctx.fillRect(len * 0.18 - tw / 2, -wid / 2 - th / 2, tw, th);
    ctx.fillRect(len * 0.18 - tw / 2, wid / 2 - th / 2, tw, th);
    ctx.save();
    ctx.translate(-len * 0.3, 0);
    ctx.rotate(-t.steer * 0.5); // 後輪で舵を切る
    ctx.fillRect(-tw / 2, -wid / 2 - th / 2 + 2 * s, tw, th);
    ctx.fillRect(-tw / 2, wid / 2 - th / 2 - 2 * s, tw, th);
    ctx.restore();

    // 車体
    var body = U.mixRgb(c.body, [255, 255, 255], fork.flashMiss * 0.5);
    ctx.fillStyle = U.rgba(body, 1);
    roundRect(ctx, -len / 2, -wid / 2, len, wid, 6 * s);
    ctx.fill();
    ctx.strokeStyle = U.rgba([255, 220, 160], 0.9);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // カウンターウェイト
    ctx.fillStyle = '#5a3412';
    roundRect(ctx, -len / 2, -wid / 2 + 3 * s, len * 0.22, wid - 6 * s, 4 * s);
    ctx.fill();
    // 運転席（ヘッドガード）
    ctx.strokeStyle = '#1b1f33';
    ctx.lineWidth = 2.5 * s;
    ctx.strokeRect(-len * 0.18, -wid * 0.36, len * 0.46, wid * 0.72);
    ctx.beginPath();
    ctx.moveTo(-len * 0.18, 0);
    ctx.lineTo(len * 0.28, 0);
    ctx.stroke();
    // 回転灯
    var blink = this.reducedMotion ? 1 : 0.5 + 0.5 * Math.sin(clock * 9);
    ctx.fillStyle = 'rgba(255,190,60,' + (0.4 + 0.6 * blink).toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(-len * 0.28, 0, 3.2 * s, 0, TAU);
    ctx.fill();
    ctx.restore();

    // 運んでいるコイル（フォークの上）。持ち上げ・下ろしの間は大きさで高さを表す
    var load = fork.load;
    if (load) {
      var lift = 1;
      if (t.state === 'lift') lift = 1 - t.timer / cfg.handleTime;
      else if (t.state === 'unload') lift = t.timer / cfg.handleTime;
      var wob = this.reducedMotion ? 0 : Math.sin(clock * 30) * load.wobble * 3 * s;
      var nose = fork.nosePoint(L);
      var back = L.coilR * 0.55;
      var coil = this.coil;
      coil.r = Math.round(L.coilR * (1 + 0.12 * lift));
      coil.x = nose.x - Math.cos(t.heading) * back - Math.sin(t.heading) * wob;
      coil.y = nose.y - Math.sin(t.heading) * back + Math.cos(t.heading) * wob;
      coil.angle = load.angle;
      coil.palette = 'ally';
      this.coils.drawBody(ctx, coil);
    }
  };

  // 車体の下の速さのメーター
  ForkliftRenderer.prototype.drawGauge = function (ctx, fork, L) {
    var load = fork.load;
    if (!load || fork.game.state !== 'playing') return;
    var c = this.config.colors;
    var t = fork.truck;
    var w = 116;
    var x = U.clamp(t.x - w / 2, L.floor.x + 4, L.floor.x + L.floor.w - w - 4);
    var y = t.y + 50 * L.s;
    if (y + 40 > L.floor.y + L.floor.h) y = t.y - 50 * L.s - 40;
    var vmax = this.config.maxSpeed * L.s;
    var sx = function (v) {
      return x + U.clamp(v / vmax, 0, 1) * w;
    };

    ctx.fillStyle = 'rgba(4,8,24,0.78)';
    roundRect(ctx, x - 6, y - 8, w + 12, 46, 5);
    ctx.fill();
    // 速さ（青=遅い / 緑=適正 / 赤=速い）
    ctx.fillStyle = U.rgba(c.slow, 0.45);
    ctx.fillRect(x, y, sx(load.band.min) - x, 9);
    ctx.fillStyle = U.rgba(c.green, 0.8);
    ctx.fillRect(sx(load.band.min), y, sx(load.band.max) - sx(load.band.min), 9);
    ctx.fillStyle = U.rgba(c.fast, 0.45);
    ctx.fillRect(sx(load.band.max), y, x + w - sx(load.band.max), 9);
    var nx = sx(t.v);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(nx, y - 1);
    ctx.lineTo(nx - 4, y - 6);
    ctx.lineTo(nx + 4, y - 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(nx - 1, y - 1, 2, 11);
    // 荷崩れ・納期
    this.meter(ctx, x, y + 15, w, load.wobble, c.fast, '荷崩れ');
    this.meter(ctx, x, y + 26, w, load.slow, c.slow, '納期');
  };

  ForkliftRenderer.prototype.meter = function (ctx, x, y, w, value, rgb, text) {
    var lw = 40;
    ctx.font = '700 10px ' + FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = U.rgba(rgb, 0.95);
    ctx.fillText(text, x, y + 3);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(x + lw, y, w - lw, 7);
    ctx.fillStyle = U.rgba(rgb, value > 0.7 ? 1 : 0.75);
    ctx.fillRect(x + lw, y, (w - lw) * U.clamp(value, 0, 1), 7);
  };

  // 事故の知らせ（床の上部の中央）
  ForkliftRenderer.prototype.drawBanner = function (ctx, fork) {
    var b = fork.banner;
    if (!b) return;
    var L = fork.layout();
    var a = U.clamp(b.life / 0.3, 0, 1); // 終わり際に消える
    var title = b.label;
    var sub = b.detail + (b.penalty ? '　−' + b.penalty + '点' : '') + (b.kind === 'accident' || b.kind === 'late' ? '　ミス' : '');
    ctx.font = '900 20px ' + FONT;
    var tw = ctx.measureText(title).width;
    ctx.font = '700 13px ' + FONT;
    var sw = ctx.measureText(sub).width;
    var w = tw + sw + 46;
    var h = 38;
    var x = L.floor.x + L.floor.w / 2 - w / 2;
    var y = L.floor.y + 12;
    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(6,8,24,0.88)';
    roundRect(ctx, x, y, w, h, 8);
    ctx.fill();
    ctx.strokeStyle = U.rgba(b.rgb, 0.95);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = U.rgba(b.rgb, 1);
    ctx.fillRect(x + 10, y + 9, 4, h - 18);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '900 20px ' + FONT;
    ctx.fillText(title, x + 22, y + h / 2 + 1);
    ctx.font = '700 13px ' + FONT;
    ctx.fillStyle = 'rgba(232,246,255,0.92)';
    ctx.fillText(sub, x + 22 + tw + 12, y + h / 2 + 1);
    ctx.globalAlpha = 1;
  };

  ForkliftRenderer.prototype.drawPopups = function (ctx, fork) {
    // 結果画面・一時停止の後ろには出さない（止まった表示が残って読みにくいため）
    var state = fork.game.state;
    if (state !== 'playing' && state !== 'dying') return;
    this.drawBanner(ctx, fork);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 16px ' + FONT;
    for (var i = 0; i < fork.popups.length; i++) {
      var pp = fork.popups[i];
      var a = Math.min(1, pp.life / pp.maxLife + 0.2);
      ctx.fillStyle = 'rgba(0,0,0,' + (0.6 * a).toFixed(3) + ')';
      ctx.fillText(pp.text, pp.x + 1, pp.y + 1);
      ctx.fillStyle = U.rgba(pp.rgb, a.toFixed(3));
      ctx.fillText(pp.text, pp.x, pp.y);
    }
  };

  DC.ForkliftRenderer = ForkliftRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
