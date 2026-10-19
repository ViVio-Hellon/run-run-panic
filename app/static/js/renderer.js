/*
 * DODGE CHAOS - 画面描画
 * 背景（ネオングリッド）・コイル・プレイヤー・爆発などの演出を Canvas に描く。
 * ゲームの状態は読み取るだけで変更しない。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;
  var GRID = 40;

  function Renderer(canvas, config) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.config = config || DC.CONFIG;
    this.coils = new DC.CoilRenderer(this.config);
    this.line = DC.LineRenderer ? new DC.LineRenderer(this.config.line, this.coils) : null;
    this.maze = DC.MazeRenderer && this.config.maze ? new DC.MazeRenderer(this.config.maze) : null;
    this.fork = DC.ForkliftRenderer && this.config.forklift ? new DC.ForkliftRenderer(this.config.forklift, this.coils) : null;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.background = null;
    this.playerSprite = null;
    this.reducedMotion = false;
    // タイトル画面の飾りのコイル（ゲームの当たり判定とは無関係）
    this.decor = [
      { fx: 0.14, fy: 0.74, size: 0.075, palette: 0, spin: 0.35, phase: 0 },
      { fx: 0.86, fy: 0.24, size: 0.06, palette: 1, spin: -0.5, phase: 1.7 },
      { fx: 0.82, fy: 0.8, size: 0.045, palette: 2, spin: 0.7, phase: 3.1 },
      { fx: 0.16, fy: 0.22, size: 0.035, palette: 1, spin: -0.8, phase: 4.2 }
    ];
    this.decorCoil = { x: 0, y: 0, r: 10, palette: 0, angle: 0, vx: 0, vy: 0 };
  }

  Renderer.prototype.resize = function (width, height, dpr) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.coils.setPixelRatio(dpr);
    this.background = this.buildBackground();
    this.playerSprite = this.buildPlayerSprite();
  };

  // 背景のグラデーションと周辺減光は画面サイズが変わったときだけ描き直す。
  // 毎フレームは画像を1枚貼るだけなので、ソフトウェア描画の環境でも軽い。
  Renderer.prototype.buildBackground = function () {
    var w = this.width;
    var h = this.height;
    // 巨大な画面ではメモリを抑えるため等倍で作る（滑らかなグラデーションなので見た目の差は小さい）
    var scale = w * h * this.dpr * this.dpr > 4200000 ? 1 : this.dpr;
    var c = root.document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    var g = c.getContext('2d');
    g.setTransform(scale, 0, 0, scale, 0, 0);

    var base = g.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    base.addColorStop(0, '#0d1640');
    base.addColorStop(0.55, '#070b22');
    base.addColorStop(1, '#020309');
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);

    var vignette = g.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.35, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.5)');
    g.fillStyle = vignette;
    g.fillRect(0, 0, w, h);
    return c;
  };

  Renderer.prototype.buildPlayerSprite = function () {
    var cfg = this.config.player;
    var cyan = this.config.colors.cyan;
    var size = Math.ceil(cfg.radius * 6);
    var dpr = this.dpr;
    var c = root.document.createElement('canvas');
    c.width = Math.ceil(size * dpr);
    c.height = Math.ceil(size * dpr);
    var g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, (size / 2) * dpr, (size / 2) * dpr);

    var halo = g.createRadialGradient(0, 0, 0, 0, 0, size / 2);
    halo.addColorStop(0, U.rgba(cyan, 0.55));
    halo.addColorStop(0.35, U.rgba(cyan, 0.18));
    halo.addColorStop(1, U.rgba(cyan, 0));
    g.fillStyle = halo;
    g.fillRect(-size / 2, -size / 2, size, size);

    g.shadowColor = U.rgba(cyan, 1);
    g.shadowBlur = 10 * dpr;
    g.strokeStyle = U.rgba(cyan, 0.95);
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, cfg.radius - 1, 0, TAU);
    g.stroke();
    g.shadowBlur = 0;

    var core = g.createRadialGradient(-2, -2, 0, 0, 0, cfg.radius * 0.62);
    core.addColorStop(0, '#ffffff');
    core.addColorStop(0.5, '#bffcff');
    core.addColorStop(1, U.rgba(cyan, 0.9));
    g.fillStyle = core;
    g.beginPath();
    g.arc(0, 0, cfg.radius * 0.6, 0, TAU);
    g.fill();
    return { canvas: c, size: size };
  };

  Renderer.prototype.render = function (game) {
    var ctx = this.ctx;
    var dpr = this.dpr;
    var ox = 0;
    var oy = 0;
    if (game.shake > 0 && !this.reducedMotion) {
      var g = this.config.gameOver;
      var power = (game.shake / g.shakeTime) * g.shakeStrength;
      ox = (Math.random() * 2 - 1) * power;
      oy = (Math.random() * 2 - 1) * power;
    }
    ctx.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    var intensity = game.state === 'title' ? 0 : game.difficulty.intensity;
    this.drawBackground(ctx, game.clock, intensity, ox !== 0 || oy !== 0);

    if (game.state === 'title') {
      this.drawDecor(ctx, game.clock);
    } else {
      var lineMode = game.mode === 'line' && game.line && this.line;
      var mazeMode = game.mode === 'maze' && game.maze && this.maze;
      var forkMode = game.mode === 'fork' && game.fork && this.fork;
      if (lineMode) this.line.draw(ctx, game.line, game.clock);
      if (mazeMode) {
        this.maze.reducedMotion = this.reducedMotion;
        this.maze.draw(ctx, game.maze, game.clock);
      }
      if (forkMode) {
        this.fork.reducedMotion = this.reducedMotion;
        this.fork.draw(ctx, game.fork, game.clock);
      }
      this.drawCoils(ctx, game.coils);
      this.drawHoming(ctx, game.coils, game.clock);
      // フォークリフトのモードでは、光点ではなく車体を動かす
      if (game.player.alive && !forkMode) this.drawPlayer(ctx, game.player, game.clock);
      this.drawParticles(ctx, game.particles);
      if (forkMode) this.fork.drawPopups(ctx, game.fork);
      if (lineMode) this.line.drawPopups(ctx, game.line);
      if (mazeMode) this.maze.drawPopups(ctx, game.maze);
    }

    if (game.flash > 0) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(255,120,230,' + (game.flash * 0.35).toFixed(3) + ')';
      ctx.fillRect(-20, -20, this.width + 40, this.height + 40);
      ctx.globalCompositeOperation = 'source-over';
    }

    if (game.state === 'playing' && game.currentWarning) this.drawWarning(ctx, game.currentWarning(), game.clock);
    if (game.state === 'playing' && game.pointer.known) this.drawReticle(ctx, game.pointer);
  };

  Renderer.prototype.drawBackground = function (ctx, clock, intensity, shaking) {
    var w = this.width;
    var h = this.height;
    var colors = this.config.colors;
    // 画面揺れの分だけはみ出る部分を塗ってから背景画像を貼る
    if (shaking) {
      ctx.fillStyle = '#020309';
      ctx.fillRect(-20, -20, w + 40, h + 40);
    }
    ctx.drawImage(this.background, 0, 0, w, h);

    // 難易度が上がるにつれてグリッドがシアン→マゼンタ寄りに変化
    var lineRgb = U.mixRgb(colors.cyan, colors.magenta, intensity * 0.75);

    var scroll = (clock * 14) % GRID;
    var majorScroll = (clock * 14) % (GRID * 4);
    var x;
    var y;

    ctx.lineWidth = 1;
    ctx.strokeStyle = U.rgba(lineRgb, 0.07);
    ctx.beginPath();
    for (x = 0.5; x <= w; x += GRID) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (y = scroll - GRID + 0.5; y <= h; y += GRID) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    ctx.strokeStyle = U.rgba(lineRgb, 0.14);
    ctx.beginPath();
    for (x = 0.5; x <= w; x += GRID * 4) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (y = majorScroll - GRID * 4 + 0.5; y <= h; y += GRID * 4) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // ゆっくり流れる走査光
    if (!this.reducedMotion) {
      var band = 140;
      var sy = ((clock * 90) % (h + band * 2)) - band;
      var sg = ctx.createLinearGradient(0, sy, 0, sy + band);
      sg.addColorStop(0, U.rgba(lineRgb, 0));
      sg.addColorStop(0.5, U.rgba(lineRgb, 0.045));
      sg.addColorStop(1, U.rgba(lineRgb, 0));
      ctx.fillStyle = sg;
      ctx.fillRect(0, sy, w, band);
    }
  };

  Renderer.prototype.drawCoils = function (ctx, coils) {
    var i;
    for (i = 0; i < coils.length; i++) this.coils.drawTrail(ctx, coils[i]);
    for (i = 0; i < coils.length; i++) this.coils.drawBody(ctx, coils[i]);
  };

  // 追尾しているコイルの印（赤い輪と、狙っている向きの短い線）
  Renderer.prototype.drawHoming = function (ctx, coils, clock) {
    var pulse = this.reducedMotion ? 0.7 : 0.55 + 0.45 * Math.sin(clock * 12);
    ctx.lineWidth = 2;
    for (var i = 0; i < coils.length; i++) {
      var c = coils[i];
      if (!c.homing || c.age > c.homing.until) continue;
      var rr = c.r * 1.35;
      ctx.strokeStyle = 'rgba(255,40,60,' + (0.45 + 0.5 * pulse).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(c.x, c.y, rr, 0, TAU);
      ctx.stroke();
      // 照準のような4つの切れ込み
      ctx.beginPath();
      for (var k = 0; k < 4; k++) {
        var a = (k * Math.PI) / 2 + clock * 2;
        ctx.moveTo(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr);
        ctx.lineTo(c.x + Math.cos(a) * (rr + 7), c.y + Math.sin(a) * (rr + 7));
      }
      ctx.stroke();
    }
  };

  // 一斉攻撃の予告。来る辺を赤く光らせ、カーテンのすき間は緑で示す
  Renderer.prototype.drawWarning = function (ctx, w, clock) {
    if (!w) return;
    var W = this.width;
    var H = this.height;
    var blink = this.reducedMotion ? 0.8 : 0.5 + 0.5 * Math.sin(clock * 18);
    var grow = 1 - w.left / w.total; // 予告が進むほど濃く
    var band = 18;
    // 辺の上の区間 [a, b]（0〜1）を帯で塗る
    function segment(edge, a, b, rgb, alpha) {
      var from = Math.max(0, Math.min(a, b));
      var to = Math.min(1, Math.max(a, b));
      ctx.fillStyle = U.rgba(rgb, alpha.toFixed(3));
      if (edge === 0) ctx.fillRect(from * W, 0, (to - from) * W, band);
      else if (edge === 2) ctx.fillRect(from * W, H - band, (to - from) * W, band);
      else if (edge === 3) ctx.fillRect(0, from * H, band, (to - from) * H);
      else ctx.fillRect(W - band, from * H, band, (to - from) * H);
    }
    function labelAt(edge, along, text) {
      var x = edge === 0 || edge === 2 ? along * W : edge === 3 ? band + 70 : W - band - 70;
      // 上の辺の文字は HUD（得点など）の下に出す
      var y = edge === 1 || edge === 3 ? along * H : edge === 0 ? 112 : H - band - 26;
      x = U.clamp(x, 100, W - 100);
      y = U.clamp(y, 112, H - 30);
      ctx.font = "900 18px 'Segoe UI', 'Hiragino Kaku Gothic ProN', 'Meiryo', system-ui, sans-serif";
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillText(text, x + 1, y + 1);
      ctx.fillStyle = 'rgba(255,80,90,' + (0.6 + 0.4 * blink).toFixed(3) + ')';
      ctx.fillText(text, x, y);
    }
    var red = [255, 40, 60];
    var alpha = (0.35 + 0.55 * grow) * (0.55 + 0.45 * blink);
    var names = { fan: '⚠ 一斉攻撃', cross: '⚠ はさみうち', curtain: '⚠ カーテン　すき間へ' };
    for (var i = 0; i < w.parts.length; i++) {
      var part = w.parts[i];
      if (part.kind === 'curtain') {
        segment(part.edge, 0, part.gapFrom, red, alpha);
        segment(part.edge, part.gapTo, 1, red, alpha);
        segment(part.edge, part.gapFrom, part.gapTo, [70, 230, 120], 0.55 + 0.35 * blink);
        labelAt(part.edge, (part.gapFrom + part.gapTo) / 2, names.curtain);
      } else {
        var pad = 0.04;
        segment(part.edge, part.from - pad, part.to + pad, red, alpha);
        if (i === 0) labelAt(part.edge, part.along, names[w.type] || names.fan);
      }
    }
  };

  Renderer.prototype.drawDecor = function (ctx, clock) {
    var minSide = Math.min(this.width, this.height);
    var coil = this.decorCoil;
    var drift = this.reducedMotion ? 0 : 1;
    for (var i = 0; i < this.decor.length; i++) {
      var d = this.decor[i];
      coil.r = Math.max(10, Math.round(minSide * d.size));
      coil.x = this.width * d.fx;
      coil.y = this.height * d.fy + Math.sin(clock * 0.8 + d.phase) * 6 * drift;
      coil.palette = d.palette;
      coil.angle = d.phase + clock * d.spin * drift;
      this.coils.drawBody(ctx, coil);
    }
  };

  Renderer.prototype.drawPlayer = function (ctx, player, clock) {
    var cyan = this.config.colors.cyan;
    var trail = player.trail;
    var n = trail.length;
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < n - 1; i++) {
      var t = (i + 1) / n;
      ctx.fillStyle = U.rgba(cyan, (0.22 * t).toFixed(3));
      ctx.beginPath();
      ctx.arc(trail[i].x, trail[i].y, player.radius * (0.25 + 0.55 * t), 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';

    var sprite = this.playerSprite;
    ctx.drawImage(sprite.canvas, player.x - sprite.size / 2, player.y - sprite.size / 2, sprite.size, sprite.size);

    // 外側を回る点線リング
    ctx.strokeStyle = U.rgba(cyan, 0.55);
    ctx.lineWidth = 1.2;
    var spin = this.reducedMotion ? 0 : clock * 2.4;
    for (var k = 0; k < 3; k++) {
      var a = spin + (k * TAU) / 3;
      ctx.beginPath();
      ctx.arc(player.x, player.y, player.radius + 5, a, a + 1.1);
      ctx.stroke();
    }
  };

  Renderer.prototype.drawParticles = function (ctx, particles) {
    if (!particles.length) return;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      var a = p.life / p.maxLife;
      ctx.strokeStyle = U.rgba(p.color, a.toFixed(3));
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  };

  // マウスカーソルの位置（プレイ中はOSのカーソルを隠すため）
  Renderer.prototype.drawReticle = function (ctx, pointer) {
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(pointer.x, pointer.y, 4, 0, TAU);
    ctx.moveTo(pointer.x - 9, pointer.y);
    ctx.lineTo(pointer.x - 6, pointer.y);
    ctx.moveTo(pointer.x + 6, pointer.y);
    ctx.lineTo(pointer.x + 9, pointer.y);
    ctx.moveTo(pointer.x, pointer.y - 9);
    ctx.lineTo(pointer.x, pointer.y - 6);
    ctx.moveTo(pointer.x, pointer.y + 6);
    ctx.lineTo(pointer.x, pointer.y + 9);
    ctx.stroke();
  };

  DC.Renderer = Renderer;
})(typeof window !== 'undefined' ? window : globalThis);
