/*
 * DODGE CHAOS - ゲーム本体（状態管理・更新・当たり判定・スコア）
 *
 * モード:
 *   dodge … コイルをよけて生き残る（GAME START）
 *   line  … コイル梱包ラインを守って出荷する（PACKING LINE / line-mode.js）
 *   maze  … 電流イライラ棒。壁とコイルに触れずに通路を抜ける（SHOCK MAZE / maze-mode.js）
 *   fork  … フォークリフトでコイルを運ぶ。速すぎても遅すぎてもだめ（FORKLIFT / forklift-mode.js）
 *
 * 状態遷移（どちらのモードも共通）:
 *   title --(開始ボタン)--> playing --(終了条件)--> dying --(演出後)--> gameover
 *   gameover --(RETRY: 同じモード)--> playing / gameover --(TITLE)--> title
 *   playing <--(Esc / 一時停止ボタン)--> paused --(終了して結果を見る)--> gameover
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
    GAMEOVER: 'gameover',
    PAUSED: 'paused'
  };

  /*
   * options: {
   *   width, height, store (よけるモードの HighScoreStore), lineStore (ラインモード用),
   *   mazeStore (イライラ棒用), forkStore (フォークリフト用), renderer, ui,
   *   rng, requestFrame, cancelFrame, config
   * }
   */
  function Game(options) {
    var cfg = (this.config = options.config || DC.CONFIG);
    this.store = options.store;
    this.lineStore = options.lineStore || new DC.HighScoreStore(null, cfg.line.storageKey);
    this.mazeStore = options.mazeStore || new DC.HighScoreStore(null, cfg.maze ? cfg.maze.storageKey : 'maze');
    this.forkStore = options.forkStore || new DC.HighScoreStore(null, cfg.forklift ? cfg.forklift.storageKey : 'fork');
    this.renderer = options.renderer || null;
    this.ui = options.ui || null;
    this.rng = options.rng || Math.random;
    this.requestFrame = options.requestFrame || null;
    this.cancelFrame = options.cancelFrame || null;
    this.spawner = new DC.Spawner(this.rng, cfg);
    var self = this;
    // 時間とともに激しくなる攻撃（一斉攻撃・追尾）。GAME START ではプレイヤーを狙う
    this.assault =
      DC.Assault && cfg.assault
        ? new DC.Assault(this, cfg.assault.dodge, {
            aim: function () {
              return { x: self.player.x, y: self.player.y, ref: 'player' };
            },
            speed: function () {
              return self.getScreenFactors().baseSpeed * self.difficulty.speedMultiplier;
            },
            sizeScale: function () {
              return self.getScreenFactors().sizeScale;
            }
          })
        : null;

    this.width = options.width || 800;
    this.height = options.height || 600;

    this.state = STATE.TITLE;
    this.mode = 'dodge';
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
    this.line = DC.LineMode ? new DC.LineMode(this) : null;
    this.maze = DC.MazeMode && cfg.maze ? new DC.MazeMode(this) : null;
    this.fork = DC.ForkliftMode && cfg.forklift ? new DC.ForkliftMode(this) : null;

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

  // mode を省略すると前回と同じモード（RETRY）
  Game.prototype.startGame = function (mode) {
    if (!this.canStart()) return false;
    if (mode === 'line' && this.line) this.mode = 'line';
    else if (mode === 'maze' && this.maze) this.mode = 'maze';
    else if (mode === 'fork' && this.fork) this.mode = 'fork';
    else if (mode === 'dodge') this.mode = 'dodge';
    this.resetRun();
    this.state = STATE.PLAYING;
    this.player.alive = true;
    this.stats.runs++;
    if (this.ui) {
      this.ui.showPlaying(this.mode);
      this.updateHud();
    }
    return true;
  };

  Game.prototype.storeFor = function (mode) {
    if (mode === 'line') return this.lineStore;
    if (mode === 'maze') return this.mazeStore;
    if (mode === 'fork') return this.forkStore;
    return this.store;
  };

  Game.prototype.updateHud = function () {
    if (!this.ui) return;
    if (this.mode === 'line') {
      var line = this.line;
      this.ui.updateLineHud(line.score, line.shipped, line.lives, Math.max(this.lineStore.best, line.score), line.remaining());
      if (this.ui.setLineHint) this.ui.setLineHint(line.time < 10);
    } else if (this.mode === 'fork') {
      var fork = this.fork;
      this.ui.updateForkHud({
        score: fork.score,
        delivered: fork.delivered,
        lives: fork.lives,
        best: Math.max(this.forkStore.best, fork.score),
        remaining: fork.remaining()
      });
    } else if (this.mode === 'maze') {
      var maze = this.maze;
      this.ui.updateMazeHud({
        score: maze.score,
        course: Math.min(maze.courseIndex + 1, maze.courseCount()),
        courses: maze.courseCount(),
        progress: Math.floor(maze.progressRatio() * 100),
        lives: maze.lives,
        best: Math.max(this.mazeStore.best, maze.score),
        remaining: maze.remaining()
      });
    } else {
      this.ui.updateHud(Math.floor(this.score), this.time, Math.max(this.store.best, Math.floor(this.score)));
    }
  };

  // ---------------------------------------------------------------------
  // 一時停止と途中終了
  // ---------------------------------------------------------------------

  Game.prototype.pause = function () {
    if (this.state !== STATE.PLAYING) return false;
    this.state = STATE.PAUSED;
    if (this.ui) this.ui.showPause();
    return true;
  };

  Game.prototype.resume = function () {
    if (this.state !== STATE.PAUSED) return false;
    this.state = STATE.PLAYING;
    if (this.ui) this.ui.hidePause(this.mode);
    return true;
  };

  Game.prototype.togglePause = function () {
    return this.state === STATE.PAUSED ? this.resume() : this.pause();
  };

  // 途中でやめる。そこまでのスコアで結果を出し、自己ベストも記録する
  Game.prototype.finishRun = function () {
    return this.endRun('quit');
  };

  // 演出なしで結果画面へ進む。reason: 'quit'（途中で終了）/ 'timeup'（制限時間）/ 'clear'（全コース突破）
  Game.prototype.endRun = function (reason) {
    if (this.state !== STATE.PAUSED && this.state !== STATE.PLAYING) return false;
    this.recordResult(null, reason);
    this.particles.length = 0;
    this.showResult();
    return true;
  };

  // 制限時間（分）を変える（梱包ラインとイライラ棒で共通）。
  // 自己ベストは制限時間ごとなので、記録先も切り替える
  Game.prototype.setLineTimeLimit = function (minutes, store, mazeStore, forkStore) {
    if (!this.line) return null;
    var m = this.line.setTimeLimit(minutes);
    if (store) this.lineStore = store;
    if (this.maze) this.maze.setTimeLimit(m);
    if (mazeStore) this.mazeStore = mazeStore;
    if (this.fork) this.fork.setTimeLimit(m);
    if (forkStore) this.forkStore = forkStore;
    return m;
  };

  // 画面のクリック。ラインモードで、止まっているコイルの工程をクリックしたとき作業が進む
  Game.prototype.click = function (x, y) {
    if (this.state !== STATE.PLAYING || this.mode !== 'line') return false;
    return this.line.click(x, y);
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
    if (this.ui) this.ui.showTitle(this.store.best, this.lineStore.best, this.mazeStore.best, this.forkStore.best);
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
    if (this.assault) this.assault.reset();
    if (this.line) this.line.reset();
    if (this.maze) this.maze.reset();
    if (this.fork) this.fork.reset();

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
        if (this.mode === 'line') this.line.step(h);
        else if (this.mode === 'maze') this.maze.step(h);
        else if (this.mode === 'fork') this.fork.step(h);
        else this.stepPlaying(h);
      }
      this.pushTrail();
      // ラインモードでは、敵を壊したときの火花などがプレイ中にも出る
      this.updateEffects(dt);
      if (this.state === STATE.PLAYING) this.updateHud();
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
    if (this.assault) this.assault.step(h, this.time);
    this.updateCoils(h);

    var hit = this.findCollision();
    if (hit) this.triggerGameOver(hit);
  };

  // maxSpeed（px/秒）を渡すと、それより速くは動かない（イライラ棒で壁を飛び越えないように）
  Game.prototype.updatePlayer = function (h, maxSpeed) {
    var p = this.player;
    var r = p.radius;
    var tx = U.clamp(this.pointer.x, r, this.width - r);
    var ty = U.clamp(this.pointer.y, r, this.height - r);
    // 指数的な追従：フレームレートに関係なく同じ速さで滑らかに近づく
    var k = 1 - Math.exp(-this.config.player.followRate * h);
    var mx = (tx - p.x) * k;
    var my = (ty - p.y) * k;
    if (maxSpeed > 0) {
      var len = Math.sqrt(mx * mx + my * my);
      var cap = maxSpeed * h;
      if (len > cap) {
        mx *= cap / len;
        my *= cap / len;
      }
    }
    p.x += mx;
    p.y += my;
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
    if (this.assault) this.assault.maybeHoming(coil, this.time, 'player');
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
      if (coil.homing) {
        var tp = this.homingPoint(coil);
        if (tp) DC.Assault.steer(coil, tp.x, tp.y, h);
      }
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

  // 追尾するコイルが狙う点（無ければ null。まっすぐ進む）
  Game.prototype.homingPoint = function (coil) {
    if (this.mode === 'line' && this.line) return this.line.homingPoint(coil);
    if (coil.ref === 'player') return this.player;
    return null;
  };

  // 今予告している一斉攻撃（描画用）
  Game.prototype.currentWarning = function () {
    if (this.mode === 'line' && this.line && this.line.assault) return this.line.assault.warning;
    if (this.mode === 'dodge' && this.assault) return this.assault.warning;
    return null;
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

  // x, y: 爆発させる位置（省略時はプレイヤーの位置）
  Game.prototype.triggerGameOver = function (hitCoil, x, y) {
    if (this.state !== STATE.PLAYING) return;
    var g = this.config.gameOver;
    this.state = STATE.DYING;
    this.player.alive = this.mode === 'line'; // ラインモードではプレイヤーではなくラインが止まる
    this.deathTimer = 0;
    this.recordResult(hitCoil, 'over');

    this.spawnExplosion(x === undefined ? this.player.x : x, y === undefined ? this.player.y : y, g.particleCount);
    this.flash = 1;
    this.shake = g.shakeTime;
    if (this.ui) this.ui.showDying(this.lastResult);
  };

  // 結果をまとめて、自己ベストを記録する。
  // reason: 'over'（ゲームオーバー）/ 'quit'（途中で終了）/ 'timeup'（制限時間）/ 'clear'（全コース突破）
  Game.prototype.recordResult = function (hitCoil, reason) {
    var isLine = this.mode === 'line';
    var isMaze = this.mode === 'maze';
    var isFork = this.mode === 'fork';
    var store = this.storeFor(this.mode);
    var finalScore = isLine ? this.line.score : isMaze ? this.maze.score : isFork ? this.fork.score : Math.floor(this.score);
    var limited = isLine ? this.line : isMaze ? this.maze : isFork ? this.fork : null;
    var isNewBest = store.submit(finalScore);
    this.lastResult = {
      mode: this.mode,
      reason: reason,
      score: finalScore,
      time: this.time,
      shipped: isLine ? this.line.shipped : 0,
      timeLimit: limited ? limited.timeLimitMinutes : 0,
      delivered: isFork ? this.fork.delivered : 0,
      // フォークリフトの事故の内訳（課内処理・微小災害・重大ヒヤリ・運搬事故）と納期遅れ
      accidents: isFork
        ? {
            internal: this.fork.accidents.internal,
            minor: this.fork.accidents.minor,
            nearMiss: this.fork.accidents.nearMiss,
            accident: this.fork.accidents.accident,
            late: this.fork.misses.late
          }
        : null,
      cleared: isMaze ? this.maze.cleared : 0,
      courses: isMaze ? this.maze.courseCount() : 0,
      best: store.best,
      isNewBest: isNewBest,
      hitCoilId: hitCoil ? hitCoil.id : null
    };
    return this.lastResult;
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

  // palette: [主な色, 2番目, 3番目]（省略時はプレイヤーの色）/ power: 速さと寿命の倍率
  Game.prototype.spawnExplosion = function (x, y, count, palette, power) {
    var colors = this.config.colors;
    var pal = palette || [colors.cyan, [255, 255, 255], colors.magenta];
    var k = power || 1;
    for (var i = 0; i < count; i++) {
      var a = this.rng() * Math.PI * 2;
      var s = U.randRange(this.rng, 80, 520) * k;
      var life = U.randRange(this.rng, 0.45, 1.1) * (0.5 + 0.5 * k);
      var roll = this.rng();
      this.particles.push({
        x: x,
        y: y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life,
        maxLife: life,
        size: U.randRange(this.rng, 1.2, 2.6),
        color: roll < 0.55 ? pal[0] : roll < 0.8 ? pal[1] : pal[2]
      });
    }
    // 粒が増えすぎないよう、古いものから捨てる
    if (this.particles.length > 400) this.particles.splice(0, this.particles.length - 400);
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
