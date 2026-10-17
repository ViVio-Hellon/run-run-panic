/*
 * DODGE CHAOS - 電流イライラ棒（SHOCK MAZE モード）の描画
 *
 * 通路（中心線を太い線で描く）、電流が流れる縁、START・チェックポイント・GOAL の円、
 * 「ここにカーソル」の案内、得点の表示を描く。状態は maze-mode.js が持ち、ここは読み取るだけ。
 *
 * 通路の縁は「太い線を引いてから、少し細い線で床を塗る」ことで作る。
 * 縁の点線（電流）も同じやり方で、床に隠れずに残った両側だけが見える。
 * shadowBlur は使わない（GPU の無い PC でも軽く動くようにするため）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;
  var FONT = "'Segoe UI', 'Hiragino Kaku Gothic ProN', 'Meiryo', system-ui, sans-serif";
  var FLOOR = '#0a1030';

  function MazeRenderer(config) {
    this.config = config;
    this.reducedMotion = false;
  }

  // 中心線をなぞる。sEnd を渡すと、始まりからその長さまで
  function tracePath(ctx, L, sEnd) {
    var pts = L.points;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    var end = sEnd === undefined ? L.total : sEnd;
    for (var i = 1; i < pts.length; i++) {
      if (L.cum[i] <= end) {
        ctx.lineTo(pts[i].x, pts[i].y);
        continue;
      }
      var seg = L.cum[i] - L.cum[i - 1];
      var t = seg > 0 ? (end - L.cum[i - 1]) / seg : 0;
      ctx.lineTo(U.lerp(pts[i - 1].x, pts[i].x, t), U.lerp(pts[i - 1].y, pts[i].y, t));
      break;
    }
  }

  MazeRenderer.prototype.draw = function (ctx, maze, clock) {
    var L = maze.layout();
    var colors = this.config.colors;
    var live = maze.armed;
    // ビリッとなった直後は縁が白く光る
    var edge = U.mixRgb(live ? colors.wire : colors.idle, [255, 255, 255], maze.shockFlash * 0.8);
    var W = L.width;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 外側のぼんやりした光
    tracePath(ctx, L);
    ctx.strokeStyle = U.rgba(edge, live ? 0.1 : 0.05);
    ctx.lineWidth = W + 22;
    ctx.stroke();
    // 縁（ここに触れると ビリッ）
    ctx.strokeStyle = U.rgba(edge, live ? 0.55 : 0.35);
    ctx.lineWidth = W + 5;
    ctx.stroke();
    // 縁を流れる電流（点線を少しずつ送る）
    if (live || maze.shockFlash > 0) {
      ctx.setLineDash([16, 12]);
      ctx.lineDashOffset = this.reducedMotion ? 0 : -clock * 90;
      ctx.strokeStyle = U.rgba(edge, 0.95);
      ctx.lineWidth = W + 5;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }
    // 床
    ctx.strokeStyle = FLOOR;
    ctx.lineWidth = W;
    ctx.stroke();
    // 中心の目安線
    ctx.setLineDash([4, 10]);
    ctx.strokeStyle = 'rgba(143,163,199,0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);

    // 進んだところ
    if (maze.progress > 0) {
      tracePath(ctx, L, maze.progress);
      ctx.strokeStyle = U.rgba(this.cyan(), 0.12);
      ctx.lineWidth = W - 4;
      ctx.stroke();
    }

    this.drawMarks(ctx, maze, L, clock);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
  };

  MazeRenderer.prototype.cyan = function () {
    return (DC.CONFIG && DC.CONFIG.colors.cyan) || [34, 243, 255];
  };

  function ring(ctx, x, y, r, rgb, alpha, width) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.strokeStyle = U.rgba(rgb, (alpha * 0.25).toFixed(3));
    ctx.lineWidth = width * 3;
    ctx.stroke();
    ctx.strokeStyle = U.rgba(rgb, alpha.toFixed(3));
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function label(ctx, text, x, y, rgb, size) {
    ctx.font = '800 ' + (size || 13) + 'px ' + FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = U.rgba(rgb, 1);
    ctx.fillText(text, x, y);
  }

  MazeRenderer.prototype.drawMarks = function (ctx, maze, L, clock) {
    var colors = this.config.colors;
    var r = L.half * 0.82;

    // チェックポイント（通ったものは塗る）
    for (var i = 1; i < L.checkpoints.length; i++) {
      var cp = L.checkpoints[i];
      var reached = maze.checkpoint >= i;
      if (reached) {
        ctx.beginPath();
        ctx.arc(cp.x, cp.y, r, 0, TAU);
        ctx.fillStyle = U.rgba(colors.check, 0.16);
        ctx.fill();
      }
      ring(ctx, cp.x, cp.y, r, colors.check, reached ? 0.9 : 0.45, 1.5);
    }

    // START と GOAL
    ring(ctx, L.start.x, L.start.y, r, colors.start, 0.85, 2);
    label(ctx, 'START', L.start.x, L.start.y, colors.start, Math.max(10, Math.min(13, L.half * 0.42)));
    this.drawGoal(ctx, L, r, clock);

    // 通電していないときは、カーソルを合わせる場所を知らせる（プレイ中だけ）
    if (!maze.armed && maze.game.state === 'playing') {
      var t = maze.target();
      var pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(clock * 6);
      var tr = r + 4 + pulse * 8;
      ring(ctx, t.x, t.y, tr, maze.checkpoint === 0 ? colors.start : colors.check, 0.5 + 0.5 * pulse, 2);
      var msg = maze.rearmTimer > 0 ? '…' : 'ここにカーソル';
      var ty = t.y - L.half - 22;
      if (ty < 18) ty = t.y + L.half + 22;
      label(ctx, msg, t.x, ty, [255, 255, 255], 14);
    }
  };

  MazeRenderer.prototype.drawGoal = function (ctx, L, r, clock) {
    var colors = this.config.colors;
    var g = L.goal;
    // 市松模様の旗のかわりに、赤白の扇形を回す
    var n = 8;
    var spin = this.reducedMotion ? 0 : clock * 0.8;
    for (var i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.moveTo(g.x, g.y);
      ctx.arc(g.x, g.y, r * 0.7, spin + (i * TAU) / n, spin + ((i + 1) * TAU) / n);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.22)' : U.rgba(colors.goal, 0.3);
      ctx.fill();
    }
    ring(ctx, g.x, g.y, r, colors.goal, 0.9, 2);
    label(ctx, 'GOAL', g.x, g.y, [255, 255, 255], Math.max(10, Math.min(13, L.half * 0.42)));
  };

  MazeRenderer.prototype.drawPopups = function (ctx, maze) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 16px ' + FONT;
    for (var i = 0; i < maze.popups.length; i++) {
      var pp = maze.popups[i];
      var a = Math.min(1, pp.life / pp.maxLife + 0.2);
      ctx.fillStyle = 'rgba(0,0,0,' + (0.6 * a).toFixed(3) + ')';
      ctx.fillText(pp.text, pp.x + 1, pp.y + 1);
      ctx.fillStyle = U.rgba(pp.rgb, a.toFixed(3));
      ctx.fillText(pp.text, pp.x, pp.y);
    }
  };

  DC.MazeRenderer = MazeRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
