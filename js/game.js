/*
 * DODGE CHAOS - ゲーム本体（状態管理・更新・当たり判定・スコア）
 *
 * 状態遷移:
 *   title --(GAME START)--> playing --(接触)--> dying --(演出後)--> gameover
 *   gameover --(RETRY)--> playing / gameover --(TITLE)--> title
 *
 * アニメーションループは requestAnimationFrame 1本だけで、状態に関係なく
 * 起動は一度きり（startLoop を何度呼んでも重複しない）。
 * コイルの生成やスコア加算は playing 状態の update 内でのみ行うため、
 * タイマー類が多重に動くことはない。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;

  var STATE = {
    TITLE: 'title',
    PLAYING: 'playing',
    DYING: 'dying',
    GAMEOVER: 'gameover'
  };

  /*
   * options: {
   *   width, height, store (HighScoreStore), renderer, ui,
   *   rng, requestFrame, cancelFrame, config
   * }
   */
  function Game(options) {
    var cfg = (this.config = options.config || DC.CONFIG);
    this.store = options.store;
    this.renderer = options.renderer || null;
    this.ui = options.ui || null;
    this.rng = options.rng || Math.random;
    this.requestFrame = options.requestFrame || null;
    this.cancelFrame = options.cancelFrame || null;
    this.spawner = new DC.Spawner(this.rng, cfg);

    this.width = options.width || 800;
    this.height = options.height || 600;

    this.state = STATE.TITLE;
    this.clock = 0; // 起動からの経過秒（背景などの演出用）
    this.pointer = { x: this.width / 2, y: this.height / 2, known: false };
    this.player = {
      x: this.width / 2,
      y: this.height / 2,
      radius: cfg.player.radius,
      hitRadius: cfg.player.hitRadius,
      alive: false,
      trail: []
    };
    this.coils = [];
    this.particles = [];
    this.time = 0; // 今回の生存時間
    this.score = 0;
    this.spawnTimer = 0;
    this.nextCoilId = 1;
    this.deathTimer = 0;
    this.lockTimer = 0;
    this.flash = 0;
    this.shake = 0;
    this.lastResult = null;
    this.difficulty = DC.getDifficulty(0, cfg.difficulty);
    this.stats = { runs: 0, spawned: 0, frames: 0 };

    this.loopRunning = false;
    this.frameId = null;
    this.lastFrameTime = null;
    this.boundFrame = this.frame.bind(this);
  }

  Game.STATE = STATE;

  // ---------------------------------------------------------------------
  // ループ
  // ---------------------------------------------------------------------

  Game.prototype.startLoop = function () {
    if (this.loopRunning || !this.requestFrame) return false;
    this.loopRunning = true;
    this.lastFrameTime = null;
    this.frameId = this.requestFrame(this.boundFrame);
    return true;
  };

  Game.prototype.stopLoop = function () {
    if (!this.loopRunning) return;
    this.loopRunning = false;
    if (this.cancelFrame && this.frameId !== null) this.cancelFrame(this.frameId);
    this.frameId = null;
  };

  Game.prototype.frame = function (now) {
    if (!this.loopRunning) return;
    this.frameId = this.requestFrame(this.boundFrame);
    var dt = 0;
    if (this.lastFrameTime !== null) dt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    this.update(dt);
    if (this.renderer) this.renderer.render(this);
  };

  // タブが非表示から戻った直後に大きな時間差が入らないようにする
  Game.prototype.resetFrameClock = function () {
    this.lastFrameTime = null;
  };

  // ---------------------------------------------------------------------
  // 入力・画面サイズ
  // ---------------------------------------------------------------------

  Game.prototype.setPointer = function (x, y) {
    this.pointer.x = x;
    this.pointer.y = y;
    this.pointer.known = true;
  };

  Game.prototype.resize = function (width, height) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.clampPlayer();
  };

  Game.prototype.clampPlayer = function () {
    var p = this.player;
    p.x = U.clamp(p.x, p.radius, this.width - p.radius);
    p.y = U.clamp(p.y, p.radius, this.height - p.radius);
  };

  // 画面サイズに応じた補正値
  Game.prototype.getScreenFactors = function () {
    var s = this.config.screen;
    var c = this.config.coil;
    var minSide = Math.min(this.width, this.height);
    var area = U.clamp((this.width * this.height) / s.referenceArea, s.minAreaFactor, s.maxAreaFactor);
    return {
      area: area,
      sizeScale: U.clamp(minSide / s.sizeReference, s.sizeScaleMin, s.sizeScaleMax),
      baseSpeed: U.clamp(minSide * c.baseSpeedRatio, c.minBaseSpeed, c.maxBaseSpeed)
    };
  };

  // ---------------------------------------------------------------------
  // 画面遷移
  // ---------------------------------------------------------------------

  Game.prototype.canStart = function () {
    if (this.state === STATE.TITLE) return true;
    return this.state === STATE.GAMEOVER && this.lockTimer <= 0;
  };

  Game.prototype.startGame = function () {
    if (!this.canStart()) return false;
    this.resetRun();
    this.state = STATE.PLAYING;
    this.player.alive = true;
    this.stats.runs++;
    if (this.ui) {
      this.ui.showPlaying();
      this.ui.updateHud(0, 0, this.store.best);
    }
    return true;
  };

  Game.prototype.goToTitle = function () {
    if (this.state !== STATE.GAMEOVER || this.lockTimer > 0) return false;
    this.state = STATE.TITLE;
    this.coils.length = 0;
    this.particles.length = 0;
    this.player.alive = false;
    this.player.trail.length = 0;
    this.flash = 0;
    this.shake = 0;
    if (this.ui) this.ui.showTitle(this.store.best);
    return true;
  };

  // 1回分のプレイ状態をすべて初期化する
  Game.prototype.resetRun = function () {
    var p = this.player;
    this.coils.length = 0;
    this.particles.length = 0;
    this.time = 0;
    this.score = 0;
    this.spawnTimer = this.config.coil.firstSpawnDelay;
    this.deathTimer = 0;
    this.lockTimer = 0;
    this.flash = 0;
    this.shake = 0;
    this.lastResult = null;
    this.difficulty = DC.getDifficulty(0, this.config.difficulty);
    this.spawner.reset();

    p.x = this.pointer.known ? this.pointer.x : this.width / 2;
    p.y = this.pointer.known ? this.pointer.y : this.height / 2;
    p.trail.length = 0;
    this.clampPlayer();
  };

  // ---------------------------------------------------------------------
  // 更新
  // ---------------------------------------------------------------------

  Game.prototype.update = function (dt) {
    if (!(dt > 0)) dt = 0;
    if (dt > this.config.maxDeltaTime) dt = this.config.maxDeltaTime;
    this.clock += dt;
    this.stats.frames++;

    if (this.state === STATE.PLAYING) {
      // 経過時間に応じて分割して更新（フレームレートに依存しない動き）
      var steps = Math.max(1, Math.ceil(dt / this.config.maxSubStep));
      var h = dt / steps;
      for (var i = 0; i < steps && this.state === STATE.PLAYING; i++) {
        this.stepPlaying(h);
      }
      this.pushTrail();
      if (this.state === STATE.PLAYING && this.ui) {
        this.ui.updateHud(Math.floor(this.score), this.time, Math.max(this.store.best, Math.floor(this.score)));
      }
    } else if (this.state === STATE.DYING) {
      this.updateEffects(dt);
      this.deathTimer += dt;
      if (this.deathTimer >= this.config.gameOver.revealDelay) this.showResult();
    } else if (this.state === STATE.GAMEOVER) {
      this.updateEffects(dt);
      if (this.lockTimer > 0) {
        this.lockTimer -= dt;
        if (this.lockTimer <= 0) {
          this.lockTimer = 0;
          if (this.ui) this.ui.setResultButtonsEnabled(true);
        }
      }
    }
  };

  Game.prototype.stepPlaying = function (h) {
    this.time += h;
    this.difficulty = DC.getDifficulty(this.time, this.config.difficulty);
    this.score = DC.getScoreAt(this.time, this.config.difficulty);

    this.updatePlayer(h);
    this.updateSpawning(h);
    this.updateCoils(h);

    var hit = this.findCollision();
    if (hit) this.triggerGameOver(hit);
  };

  Game.prototype.updatePlayer = function (h) {
    var p = this.player;
    var r = p.radius;
    var tx = U.clamp(this.pointer.x, r, this.width - r);
    var ty = U.clamp(this.pointer.y, r, this.height - r);
    // 指数的な追従：フレームレートに関係なく同じ速さで滑らかに近づく
    var k = 1 - Math.exp(-this.config.player.followRate * h);
    p.x += (tx - p.x) * k;
    p.y += (ty - p.y) * k;
    if (Math.abs(tx - p.x) < 0.05) p.x = tx;
    if (Math.abs(ty - p.y) < 0.05) p.y = ty;
    this.clampPlayer();
  };

  Game.prototype.pushTrail = function () {
    var p = this.player;
    p.trail.push({ x: p.x, y: p.y });
    if (p.trail.length > this.config.player.trailLength) p.trail.shift();
  };

  Game.prototype.getMaxCoils = function (factors) {
    var limit = this.config.difficulty.absoluteMaxCoils;
    return Math.min(limit, Math.round(this.difficulty.maxCoils * U.clamp(Math.sqrt(factors.area), 0.8, 1.3)));
  };

  Game.prototype.updateSpawning = function (h) {
    var c = this.config.coil;
    this.spawnTimer -= h;
    if (this.spawnTimer > 0) return;

    var factors = this.getScreenFactors();
    if (this.coils.length >= this.getMaxCoils(factors)) {
      this.spawnTimer = c.retryDelay;
      return;
    }

    var coil = this.spawner.createCoil({
      width: this.width,
      height: this.height,
      player: this.player,
      coils: this.coils,
      speedMultiplier: this.difficulty.speedMultiplier,
      sizeScale: factors.sizeScale,
      baseSpeed: factors.baseSpeed
    });

    if (!coil) {
      this.spawnTimer = c.retryDelay;
      return;
    }

    coil.id = this.nextCoilId++;
    this.coils.push(coil);
    this.stats.spawned++;
    // 出現間隔にばらつきを持たせ、同時出現を避ける
    var interval = (this.difficulty.spawnInterval / Math.sqrt(factors.area)) * U.randRange(this.rng, 0.75, 1.25);
    this.spawnTimer = Math.max(c.minSpawnGap, interval);
  };

  Game.prototype.isOutside = function (coil) {
    var c = this.config.coil;
    var m = c.despawnMargin + coil.r * 2;
    return coil.x < -m || coil.x > this.width + m || coil.y < -m || coil.y > this.height + m;
  };

  Game.prototype.updateCoils = function (h) {
    var coils = this.coils;
    var maxAge = this.config.coil.maxAge;
    var write = 0;
    for (var i = 0; i < coils.length; i++) {
      var coil = coils[i];
      coil.x += coil.vx * h;
      coil.y += coil.vy * h;
      coil.angle += coil.spin * h;
      coil.age += h;
      // 画面外へ十分に離れたもの・寿命を超えたものは削除
      if (coil.age > maxAge || this.isOutside(coil)) continue;
      coils[write++] = coil;
    }
    coils.length = write;
  };

  // コイルは正面の円と奥側の円を結んだカプセル形状として判定する
  Game.prototype.findCollision = function () {
    var p = this.player;
    var c = this.config.coil;
    for (var i = 0; i < this.coils.length; i++) {
      var coil = this.coils[i];
      var reach = coil.r * c.hitboxScale + p.hitRadius;
      var bx = coil.x + coil.r * c.depthX;
      var by = coil.y + coil.r * c.depthY;
      // 大まかな範囲外判定で計算を省く
      if (Math.abs(p.x - coil.x) > reach + coil.r || Math.abs(p.y - coil.y) > reach + coil.r) continue;
      if (U.distSqPointSegment(p.x, p.y, coil.x, coil.y, bx, by) < reach * reach) return coil;
    }
    return null;
  };

  Game.prototype.triggerGameOver = function (hitCoil) {
    if (this.state !== STATE.PLAYING) return;
    var g = this.config.gameOver;
    this.state = STATE.DYING;
    this.player.alive = false;
    this.deathTimer = 0;

    var finalScore = Math.floor(this.score);
    var isNewBest = this.store.submit(finalScore);
    this.lastResult = {
      score: finalScore,
      time: this.time,
      best: this.store.best,
      isNewBest: isNewBest,
      hitCoilId: hitCoil ? hitCoil.id : null
    };

    this.spawnExplosion(this.player.x, this.player.y, g.particleCount);
    this.flash = 1;
    this.shake = g.shakeTime;
    if (this.ui) this.ui.showDying(this.lastResult);
  };

  Game.prototype.showResult = function () {
    this.state = STATE.GAMEOVER;
    this.lockTimer = this.config.gameOver.buttonLock;
    if (this.ui) {
      this.ui.showGameOver(this.lastResult);
      this.ui.setResultButtonsEnabled(false);
    }
  };

  // ---------------------------------------------------------------------
  // 演出
  // ---------------------------------------------------------------------

  Game.prototype.spawnExplosion = function (x, y, count) {
    var colors = this.config.colors;
    for (var i = 0; i < count; i++) {
      var a = this.rng() * Math.PI * 2;
      var s = U.randRange(this.rng, 80, 520);
      var life = U.randRange(this.rng, 0.45, 1.1);
      var roll = this.rng();
      this.particles.push({
        x: x,
        y: y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life,
        maxLife: life,
        size: U.randRange(this.rng, 1.2, 2.6),
        color: roll < 0.55 ? colors.cyan : roll < 0.8 ? [255, 255, 255] : colors.magenta
      });
    }
  };

  Game.prototype.updateEffects = function (dt) {
    var parts = this.particles;
    var drag = Math.exp(-3.2 * dt);
    var write = 0;
    for (var i = 0; i < parts.length; i++) {
      var pt = parts[i];
      pt.life -= dt;
      if (pt.life <= 0) continue;
      pt.vx *= drag;
      pt.vy *= drag;
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      parts[write++] = pt;
    }
    parts.length = write;
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 3);
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt);
  };

  DC.Game = Game;
})(typeof window !== 'undefined' ? window : globalThis);
