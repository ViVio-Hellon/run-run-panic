/*
 * DODGE CHAOS - コイル梱包ラインの描画
 *
 * ライン（右から左へ流れるコンベヤー）、4つの工程、ラインのコイル、パレット、
 * 得点の表示を描く。状態は line-mode.js が持ち、ここは読み取るだけ。
 *
 *   ① 緑  1周      … コイルを囲むリング。作業中は回転する光と進み具合
 *   ② 黄  計量     … はかりの台と重さの表示
 *   ③ 黒  吊り上げ … 門型クレーンとフック。作業中は吊り上げてパレットへ
 *   ④ 赤  出荷     … ゲート。通過すると出荷
 *
 * 光の表現は shadowBlur を使わず、太く薄い線と細く明るい線の重ね描きにしている
 * （GPU の無い PC でも軽く動くようにするため）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;
  var STAGE = { WRAP: 0, WEIGH: 1, CRANE: 2, SHIP: 3, DONE: 4 };
  var LINE_RGB = [120, 190, 255];
  var FONT = "'Segoe UI', 'Hiragino Kaku Gothic ProN', 'Meiryo', system-ui, sans-serif";

  function LineRenderer(config, coilRenderer) {
    this.config = config;
    this.coils = coilRenderer;
    this.productCoil = { x: 0, y: 0, r: 10, palette: 'ally', angle: 0, vx: 0, vy: 0 };
  }

  // 光る線（太く薄い線 + 細く明るい線）
  function glowStroke(ctx, rgb, width, alpha) {
    ctx.strokeStyle = U.rgba(rgb, (0.22 * alpha).toFixed(3));
    ctx.lineWidth = width * 3.2;
    ctx.stroke();
    ctx.strokeStyle = U.rgba(rgb, (0.95 * alpha).toFixed(3));
    ctx.lineWidth = width;
    ctx.stroke();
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

  // ---------------------------------------------------------------------
  // 全体
  // ---------------------------------------------------------------------
  LineRenderer.prototype.draw = function (ctx, line, clock) {
    var L = line.layout();
    this.drawConveyor(ctx, L, clock);
    this.drawWeighBase(ctx, line, L);
    this.drawShipGate(ctx, line, L, false);
    for (var i = 0; i < line.products.length; i++) this.drawProduct(ctx, line, line.products[i], L);
    this.drawWrapRing(ctx, line, L, clock);
    this.drawCrane(ctx, line, L);
    this.drawShipGate(ctx, line, L, true);
    this.drawLabels(ctx, line, L, clock);
  };

  // ---------------------------------------------------------------------
  // ライン
  // ---------------------------------------------------------------------
  LineRenderer.prototype.drawConveyor = function (ctx, L, clock) {
    var top = L.y - L.band / 2;
    var g = ctx.createLinearGradient(0, top, 0, top + L.band);
    g.addColorStop(0, '#18244a');
    g.addColorStop(0.5, '#101a3a');
    g.addColorStop(1, '#0a1128');
    ctx.fillStyle = g;
    ctx.fillRect(0, top, L.width, L.band);

    // ローラー（左へ流れる）
    var pitch = 26;
    var offset = (clock * L.speed) % pitch;
    ctx.strokeStyle = U.rgba(LINE_RGB, 0.14);
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (var x = pitch - offset; x < L.width; x += pitch) {
      ctx.moveTo(x, top + 4);
      ctx.lineTo(x, top + L.band - 4);
    }
    ctx.stroke();

    // 流れる向き（左向きの矢印）
    ctx.fillStyle = U.rgba(LINE_RGB, 0.18);
    var arrowPitch = 160;
    var aOffset = (clock * L.speed) % arrowPitch;
    for (var ax = arrowPitch - aOffset; ax < L.width + 20; ax += arrowPitch) {
      ctx.beginPath();
      ctx.moveTo(ax - 12, L.y);
      ctx.lineTo(ax + 4, L.y - 9);
      ctx.lineTo(ax + 4, L.y + 9);
      ctx.closePath();
      ctx.fill();
    }

    // 縁の光
    ctx.beginPath();
    ctx.moveTo(0, top + 0.5);
    ctx.lineTo(L.width, top + 0.5);
    ctx.moveTo(0, top + L.band - 0.5);
    ctx.lineTo(L.width, top + L.band - 0.5);
    glowStroke(ctx, LINE_RGB, 1.5, 0.8);
  };

  // ---------------------------------------------------------------------
  // ラインのコイル
  // ---------------------------------------------------------------------
  LineRenderer.prototype.drawProduct = function (ctx, line, p, L) {
    var pos = line.productPosition(p, L);
    var r = L.r;

    // パレット（コイルの下に敷く木の台）
    if (p.pallet) {
      var px = pos.x - r * 1.25;
      var py = L.y - r * 1.15;
      var size = r * 2.5;
      ctx.fillStyle = '#6b4a2b';
      ctx.fillRect(px, py, size + r * 0.35, size);
      ctx.strokeStyle = '#3e2a17';
      ctx.lineWidth = Math.max(1, r * 0.06);
      ctx.beginPath();
      for (var k = 1; k < 4; k++) {
        ctx.moveTo(px, py + (size * k) / 4);
        ctx.lineTo(px + size + r * 0.35, py + (size * k) / 4);
      }
      ctx.stroke();
      ctx.strokeStyle = '#a7784a';
      ctx.strokeRect(px + 0.5, py + 0.5, size + r * 0.35 - 1, size - 1);
    }

    // 吊り上げ中の影
    if (p.lift > 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(pos.x + r * 0.2, L.y + r * 0.1, r * (1.1 - p.lift * 0.25), r * 0.35, 0, 0, TAU);
      ctx.fill();
    }

    var coil = this.productCoil;
    coil.x = pos.x;
    coil.y = pos.y;
    coil.r = r;
    coil.angle = p.angle;
    this.coils.drawBody(ctx, coil);

    // 梱包材（1周の工程を終えたコイル）
    if (p.wrapped) {
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r * 0.93, 0, TAU);
      ctx.strokeStyle = 'rgba(200, 240, 255, 0.35)';
      ctx.lineWidth = r * 0.14;
      ctx.stroke();
    }

    // 重さの札
    if (p.weight !== null) {
      var text = p.weight.toFixed(1) + 't';
      ctx.font = '600 ' + Math.max(10, Math.round(r * 0.36)) + 'px ui-monospace, Consolas, monospace';
      var tw = ctx.measureText(text).width + 8;
      var ty = pos.y + r * 1.02;
      ctx.fillStyle = 'rgba(20, 16, 0, 0.85)';
      roundRect(ctx, pos.x - tw / 2, ty, tw, r * 0.5, 3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 196, 0, 0.9)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#ffd84a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, pos.x, ty + r * 0.26);
    }
  };

  // ---------------------------------------------------------------------
  // 工程
  // ---------------------------------------------------------------------
  LineRenderer.prototype.drawWrapRing = function (ctx, line, L, clock) {
    var st = this.config.stations[STAGE.WRAP];
    var x = line.stationX(STAGE.WRAP, L);
    var R = L.r * 1.55;
    var working = line.workingAt(STAGE.WRAP);

    ctx.beginPath();
    ctx.arc(x, L.y, R, 0, TAU);
    ctx.fillStyle = U.rgba(st.rgb, 0.06);
    ctx.fill();
    glowStroke(ctx, st.rgb, 3, 0.9);

    // 作業中：回る光と、1周のうちどこまで進んだか
    if (working) {
      var spin = clock * 7;
      ctx.lineCap = 'round';
      for (var i = 0; i < 3; i++) {
        var a = spin + (i * TAU) / 3;
        ctx.beginPath();
        ctx.arc(x, L.y, R + 7, a, a + 0.6);
        ctx.strokeStyle = U.rgba(st.rgb, 0.9);
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(x, L.y, R - 6, -Math.PI / 2, -Math.PI / 2 + TAU * working.work);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
  };

  LineRenderer.prototype.drawWeighBase = function (ctx, line, L) {
    var st = this.config.stations[STAGE.WEIGH];
    var x = line.stationX(STAGE.WEIGH, L);
    var size = L.r * 2.6;
    var top = L.y - size / 2;
    ctx.fillStyle = U.rgba(st.rgb, 0.16);
    ctx.fillRect(x - size / 2, top, size, size);
    ctx.beginPath();
    ctx.rect(x - size / 2, top, size, size);
    glowStroke(ctx, st.rgb, 2.5, 0.9);

    // 表示器（台の上）
    var p = line.workingAt(STAGE.WEIGH);
    var shown = '--.-';
    if (p) shown = (U.lerp(0, 20, p.work) + (p.work * 7.3) % 1).toFixed(1);
    var w = Math.max(54, L.r * 1.8);
    var h = Math.max(18, L.r * 0.55);
    var dy = top - h - 6;
    ctx.fillStyle = '#141000';
    roundRect(ctx, x - w / 2, dy, w, h, 3);
    ctx.fill();
    ctx.strokeStyle = U.rgba(st.rgb, 0.9);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#ffd84a';
    ctx.font = '600 ' + Math.round(h * 0.7) + 'px ui-monospace, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(shown + ' t', x, dy + h / 2 + 1);
  };

  LineRenderer.prototype.drawCrane = function (ctx, line, L) {
    var st = this.config.stations[STAGE.CRANE];
    var x = line.stationX(STAGE.CRANE, L);
    var span = L.r * 1.75;
    var top = L.y - L.band * 1.45;
    var bottom = L.y + L.band * 0.55;
    var beam = Math.max(8, L.band * 0.2);
    var leg = Math.max(6, L.band * 0.12);

    // 吊っているコイル（無ければフックだけ）
    var p = line.workingAt(STAGE.CRANE) || line.waitingAt(STAGE.CRANE);
    var hookY = top + beam + L.band * 0.35;
    if (p) {
      var pos = line.productPosition(p, L);
      if (p.status === 'working') hookY = pos.y - L.r * 0.95;
    }
    ctx.strokeStyle = 'rgba(210, 216, 230, 0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 4, top + beam);
    ctx.lineTo(x - 4, hookY);
    ctx.moveTo(x + 4, top + beam);
    ctx.lineTo(x + 4, hookY);
    ctx.stroke();
    ctx.fillStyle = '#c9d0de';
    ctx.fillRect(x - 9, hookY - 4, 18, 7);

    // 門型の枠（黒）
    ctx.fillStyle = '#0d0f16';
    ctx.fillRect(x - span - leg, top, leg, bottom - top);
    ctx.fillRect(x + span, top, leg, bottom - top);
    ctx.fillRect(x - span - leg, top, span * 2 + leg * 2, beam);
    // 足
    ctx.fillRect(x - span - leg, bottom - leg, leg * 2.6, leg);
    ctx.fillRect(x + span - leg * 1.6, bottom - leg, leg * 2.6, leg);
    ctx.strokeStyle = U.rgba(st.rgb, 0.85);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x - span - leg + 0.5, top + 0.5, leg - 1, bottom - top - 1);
    ctx.strokeRect(x + span + 0.5, top + 0.5, leg - 1, bottom - top - 1);
    ctx.strokeRect(x - span - leg + 0.5, top + 0.5, span * 2 + leg * 2 - 1, beam - 1);
  };

  // 出荷のゲート。back=false で奥側（コイルの前に描く）、true で手前の柱
  LineRenderer.prototype.drawShipGate = function (ctx, line, L, front) {
    var st = this.config.stations[STAGE.SHIP];
    var x = line.stationX(STAGE.SHIP, L);
    var w = Math.max(16, L.band * 0.5);
    var h = L.band * 1.25;
    var top = L.y - h / 2;
    if (!front) {
      ctx.fillStyle = U.rgba(st.rgb, 0.28);
      ctx.fillRect(x - w / 2, top, w, h);
      return;
    }
    ctx.fillStyle = U.rgba(st.rgb, 0.22);
    ctx.fillRect(x - w / 2, top, w, h);
    ctx.beginPath();
    ctx.rect(x - w / 2, top, w, h);
    glowStroke(ctx, st.rgb, 2.5, 0.95);
  };

  // ---------------------------------------------------------------------
  // 工程名と「クリック」の合図
  // ---------------------------------------------------------------------
  LineRenderer.prototype.drawLabels = function (ctx, line, L, clock) {
    var stations = this.config.stations;
    var labelY = L.y - L.band * 1.75;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var i = 0; i < stations.length; i++) {
      var st = stations[i];
      var x = line.stationX(i, L);
      var text = ['①', '②', '③', '④'][i] + ' ' + st.label;
      ctx.font = '700 14px ' + FONT;
      ctx.fillStyle = 'rgba(232, 246, 255, 0.92)';
      ctx.fillText(text, x, labelY);
      var tw = ctx.measureText(text).width;
      ctx.fillStyle = U.rgba(st.rgb, 0.9);
      ctx.fillRect(x - tw / 2, labelY + 10, tw, 2);

      if (i < STAGE.SHIP && line.waitingAt(i)) {
        var rect = line.stationRect(i, L);
        var pulse = 0.55 + 0.45 * Math.sin(clock * 8);
        ctx.setLineDash([8, 6]);
        roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 8);
        ctx.strokeStyle = U.rgba(st.rgb, (0.5 + 0.5 * pulse).toFixed(3));
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '800 15px ' + FONT;
        ctx.fillStyle = U.rgba([255, 255, 255], (0.6 + 0.4 * pulse).toFixed(3));
        ctx.fillText('CLICK!', x, labelY - 20);
      }
    }
  };

  // 得点などの文字（敵や火花より手前に描く）
  LineRenderer.prototype.drawPopups = function (ctx, line) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 16px ' + FONT;
    for (var i = 0; i < line.popups.length; i++) {
      var pp = line.popups[i];
      var a = Math.min(1, pp.life / pp.maxLife + 0.2);
      ctx.fillStyle = 'rgba(0,0,0,' + (0.6 * a).toFixed(3) + ')';
      ctx.fillText(pp.text, pp.x + 1, pp.y + 1);
      ctx.fillStyle = U.rgba(pp.rgb, a.toFixed(3));
      ctx.fillText(pp.text, pp.x, pp.y);
    }
  };

  DC.LineRenderer = LineRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
