/*
 * DODGE CHAOS - 電流イライラ棒（SHOCK MAZE モード）の処理
 *
 * 画面に通路が1本あり、START から GOAL までマウスで進む。
 *
 *   ・START の円にカーソルを合わせると「通電」して始まる
 *   ・通路の縁（壁）に触れると ビリッ。外から飛んでくるコイルに当たっても ビリッ
 *   ・ビリッとなったら、最後に通ったチェックポイントにカーソルを戻して通電し直す
 *   ・GOAL に着くと次のコース。3コースすべて抜けたら ALL CLEAR
 *   ・ビリッが3回、または制限時間（梱包ラインと共通の 1〜5分）が来たら終わり
 *
 * 通路は「折れ線（中心線）と幅」で表す。プレイヤーの中心から中心線までの距離に
 * 当たり判定の半径を足したものが、幅の半分を超えたら壁に触れたことになる。
 * 描画も同じ折れ線を太い線（角と端は丸め）で描くので、見た目と判定がずれない。
 *
 * プレイヤーは1刻みで何十 px も動くことがあるため、動いた線の途中も細かい間隔で
 * 確かめる（壁を飛び越えて隣の通路へ抜けられないように）。
 * ここは描画をしない（maze-renderer.js が描く）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;

  // ---------------------------------------------------------------------
  // 折れ線の計算
  // ---------------------------------------------------------------------

  // 点から線分への最も近い点（t: 線分上の位置 0〜1、d2: 距離の2乗）
  function projectOnSegment(px, py, ax, ay, bx, by) {
    var abx = bx - ax;
    var aby = by - ay;
    var lenSq = abx * abx + aby * aby;
    var t = 0;
    if (lenSq > 0) {
      t = ((px - ax) * abx + (py - ay) * aby) / lenSq;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
    }
    var cx = ax + abx * t;
    var cy = ay + aby * t;
    return { t: t, x: cx, y: cy, d2: (px - cx) * (px - cx) + (py - cy) * (py - cy) };
  }

  function cross(ax, ay, bx, by, cx, cy) {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  }

  // 2本の線分の距離（交わっていれば 0）
  function segmentDistance(a, b, c, d) {
    var d1 = cross(a.x, a.y, b.x, b.y, c.x, c.y);
    var d2 = cross(a.x, a.y, b.x, b.y, d.x, d.y);
    var d3 = cross(c.x, c.y, d.x, d.y, a.x, a.y);
    var d4 = cross(c.x, c.y, d.x, d.y, b.x, b.y);
    if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
    return Math.sqrt(
      Math.min(
        U.distSqPointSegment(a.x, a.y, c.x, c.y, d.x, d.y),
        U.distSqPointSegment(b.x, b.y, c.x, c.y, d.x, d.y),
        U.distSqPointSegment(c.x, c.y, a.x, a.y, b.x, b.y),
        U.distSqPointSegment(d.x, d.y, a.x, a.y, b.x, b.y)
      )
    );
  }

  // 隣り合わない線分どうしの最も近い距離（通路と通路の間隔）
  function minPassGap(points) {
    var best = Infinity;
    for (var i = 0; i < points.length - 1; i++) {
      for (var j = i + 2; j < points.length - 1; j++) {
        best = Math.min(best, segmentDistance(points[i], points[i + 1], points[j], points[j + 1]));
      }
    }
    return best;
  }

  /*
   * コースを画面に置く。範囲の大きさ・向きに合わせて通路の位置と幅を決める。
   * 返す値: { points, cum(各点までの長さ), total, width, half, checkpoints, start, goal, gap, transposed }
   */
  function buildLayout(course, width, height, cfg) {
    var left = cfg.marginSide;
    var top = cfg.marginTop;
    var rw = Math.max(40, width - cfg.marginSide * 2);
    var rh = Math.max(40, height - cfg.marginTop - cfg.marginBottom);
    // 縦長の画面では、横長に作ったコースを縦横入れ替えて置く
    var transposed = rh > rw * 1.05;
    var minSide = Math.min(rw, rh);
    var w = U.clamp(course.width * minSide, cfg.minWidth, course.maxWidth || cfg.maxWidth);
    var points = null;
    var gap = Infinity;

    // 幅を決めると置ける範囲が決まり、範囲が決まると通路の間隔が決まる。2回回せば落ち着く
    for (var pass = 0; pass < 3; pass++) {
      var inset = w / 2 + 4;
      var iw = Math.max(1, rw - inset * 2);
      var ih = Math.max(1, rh - inset * 2);
      points = [];
      for (var i = 0; i < course.points.length; i++) {
        var u = course.points[i][transposed ? 1 : 0];
        var v = course.points[i][transposed ? 0 : 1];
        points.push({ x: left + inset + u * iw, y: top + inset + v * ih });
      }
      gap = minPassGap(points);
      var cap = gap * cfg.gapRatio;
      if (w <= cap + 0.01) break;
      w = cap; // 通路どうしがくっつかないよう、狭い画面では細くする
    }

    var cum = [0];
    for (var k = 1; k < points.length; k++) {
      var dx = points[k].x - points[k - 1].x;
      var dy = points[k].y - points[k - 1].y;
      cum.push(cum[k - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    var L = {
      points: points,
      cum: cum,
      total: cum[cum.length - 1],
      width: w,
      half: w / 2,
      gap: gap,
      transposed: transposed,
      checkpoints: []
    };
    L.start = { s: 0, x: points[0].x, y: points[0].y };
    L.goal = { s: L.total, x: points[points.length - 1].x, y: points[points.length - 1].y };
    // チェックポイント: [0] は START。通ったところからやり直せる
    L.checkpoints.push(L.start);
    for (var c = 0; c < course.checkpoints.length; c++) {
      var at = pointAt(L, course.checkpoints[c] * L.total);
      L.checkpoints.push({ s: course.checkpoints[c] * L.total, x: at.x, y: at.y });
    }
    return L;
  }

  // 中心線の始まりから長さ s のところの点
  function pointAt(L, s) {
    var pts = L.points;
    if (s <= 0) return { x: pts[0].x, y: pts[0].y };
    for (var i = 1; i < pts.length; i++) {
      if (s <= L.cum[i]) {
        var seg = L.cum[i] - L.cum[i - 1];
        var t = seg > 0 ? (s - L.cum[i - 1]) / seg : 0;
        return { x: U.lerp(pts[i - 1].x, pts[i].x, t), y: U.lerp(pts[i - 1].y, pts[i].y, t) };
      }
    }
    var last = pts[pts.length - 1];
    return { x: last.x, y: last.y };
  }

  // 中心線で最も近い点。d: 距離 / s: 始まりからの長さ / x,y: その点
  function closest(L, x, y) {
    var pts = L.points;
    var best = null;
    for (var i = 0; i < pts.length - 1; i++) {
      var pr = projectOnSegment(x, y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
      if (!best || pr.d2 < best.d2) {
        best = pr;
        best.s = L.cum[i] + pr.t * (L.cum[i + 1] - L.cum[i]);
      }
    }
    return { d: Math.sqrt(best.d2), s: best.s, x: best.x, y: best.y };
  }

  // ---------------------------------------------------------------------
  // モード本体
  // ---------------------------------------------------------------------

  function MazeMode(game) {
    this.game = game;
    this.config = game.config.maze;
    this.timeLimitMinutes = game.config.line ? game.config.line.timeLimitDefault : 3;
    this.layoutCache = null;
    this.reset();
  }

  MazeMode.buildLayout = buildLayout;
  MazeMode.closest = closest;
  MazeMode.pointAt = pointAt;
  MazeMode.minPassGap = minPassGap;

  // 自己ベストを保存するキー（制限時間ごとに別）
  MazeMode.bestKey = function (config, minutes) {
    return config.storageKey + '.' + minutes + 'm';
  };

  MazeMode.prototype.setTimeLimit = function (minutes) {
    this.timeLimitMinutes = minutes;
    this.timeLimit = minutes * 60;
    return minutes;
  };

  MazeMode.prototype.remaining = function () {
    return Math.max(0, this.timeLimit - this.time);
  };

  MazeMode.prototype.reset = function () {
    this.courseIndex = 0;
    this.cleared = 0;
    this.lives = this.config.lives;
    this.time = 0;
    this.timeLimit = this.timeLimitMinutes * 60;
    this.started = false; // 最初に通電するまでは時間を進めない
    this.armed = false; // 通電中（壁とコイルの判定が効いている）
    this.rearmTimer = 0;
    this.progress = 0; // 今のコースで進んだ一番先（中心線の長さ）
    this.checkpoint = 0; // やり直す場所（layout().checkpoints の番号）
    this.banked = 0; // 抜けたコースとボーナスの得点
    this.score = 0;
    this.coilTimer = this.config.firstCoilDelay;
    this.shocks = 0;
    this.shockFlash = 0; // ビリッとなった直後の縁の光（1→0）
    this.lastShock = null;
    this.popups = [];
    this.pairs = 0;
    this.allClear = false;
    this.difficulty = U.interpolateKeys(this.config.keyframes, 0);
  };

  MazeMode.prototype.course = function () {
    var list = this.config.courses;
    return list[Math.min(this.courseIndex, list.length - 1)];
  };

  MazeMode.prototype.courseCount = function () {
    return this.config.courses.length;
  };

  // 画面の大きさとコースが変わったときだけ置き直す
  MazeMode.prototype.layout = function () {
    var g = this.game;
    var c = this.layoutCache;
    if (c && c.w === g.width && c.h === g.height && c.course === this.courseIndex) return c.L;
    var L = buildLayout(this.course(), g.width, g.height, this.config);
    this.layoutCache = { w: g.width, h: g.height, course: this.courseIndex, L: L };
    return L;
  };

  // 今のコースの進み具合（0〜1）
  MazeMode.prototype.progressRatio = function () {
    var L = this.layout();
    return L.total > 0 ? U.clamp(this.progress / L.total, 0, 1) : 0;
  };

  // 通電し直す場所
  MazeMode.prototype.target = function () {
    var L = this.layout();
    return L.checkpoints[Math.min(this.checkpoint, L.checkpoints.length - 1)];
  };

  // 壁に触れずにいられる、中心線からの距離
  MazeMode.prototype.clearance = function (L) {
    return L.half - this.game.player.hitRadius;
  };

  // ---------------------------------------------------------------------
  // 更新（Game.update から細かい刻みで呼ばれる）
  // ---------------------------------------------------------------------
  MazeMode.prototype.step = function (h) {
    var g = this.game;
    var p = g.player;
    if (this.started) {
      this.time += h;
      g.time = this.time;
    }
    var d = (this.difficulty = U.interpolateKeys(this.config.keyframes, this.time));
    g.difficulty = { phase: 0, intensity: d.intensity, maxCoils: Math.round(d.maxCoils) };

    var L = this.layout();
    var fromX = p.x;
    var fromY = p.y;
    // 通電中だけ速さを抑える（通電前は、カーソルへすぐ追いつける方がよい）
    g.updatePlayer(h, this.armed ? this.config.playerMaxSpeed : 0);

    if (this.armed) {
      this.sweep(L, fromX, fromY, p.x, p.y);
      if (this.armed) this.checkGoal(L);
    } else {
      this.tryArm(L, h);
    }

    if (g.state === 'playing') {
      if (this.armed) this.updateCoilSpawn(h);
      g.updateCoils(h);
      if (this.armed) {
        var hit = g.findCollision();
        if (hit) this.shock(p.x, p.y, hit);
      }
    }

    this.updatePopups(h);
    if (this.shockFlash > 0) this.shockFlash = Math.max(0, this.shockFlash - h * 2.5);
    this.score = this.banked + this.progressPoints(L);
    g.score = this.score;

    if (g.state === 'playing' && this.started && this.time >= this.timeLimit) {
      this.time = this.timeLimit;
      g.time = this.timeLimit;
      g.endRun('timeup');
    }
  };

  MazeMode.prototype.progressPoints = function (L) {
    if (!(L.total > 0)) return 0;
    var percent = Math.floor(U.clamp(this.progress / L.total, 0, 1) * 100 + 1e-9);
    return percent * this.config.score.percent;
  };

  // チェックポイントにカーソルを合わせたら通電する
  MazeMode.prototype.tryArm = function (L, h) {
    if (this.rearmTimer > 0) {
      this.rearmTimer -= h || 0;
      return false;
    }
    var p = this.game.player;
    var t = this.target();
    var dx = p.x - t.x;
    var dy = p.y - t.y;
    var reach = Math.max(4, this.clearance(L));
    if (dx * dx + dy * dy > reach * reach) return false;
    this.armed = true;
    if (!this.started) this.started = true;
    this.progress = Math.max(this.progress, t.s);
    this.coilTimer = Math.max(this.coilTimer, this.config.firstCoilDelay);
    this.addPopup(t.x, t.y - L.half - 14, '通電', this.config.colors.wire, 0.8);
    return true;
  };

  // 動いた線の途中も細かく確かめる。壁に触れたら、触れた位置で ビリッ
  MazeMode.prototype.sweep = function (L, x0, y0, x1, y1) {
    var dx = x1 - x0;
    var dy = y1 - y0;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var n = Math.max(1, Math.ceil(dist / this.config.sampleStep));
    var limit = this.clearance(L);
    for (var i = 1; i <= n; i++) {
      var x = x0 + (dx * i) / n;
      var y = y0 + (dy * i) / n;
      var c = closest(L, x, y);
      if (c.d > limit) {
        // 中心線から外へ向かって、縁の上の点を触れた位置とする
        var k = c.d > 0 ? L.half / c.d : 0;
        this.shock(c.x + (x - c.x) * k, c.y + (y - c.y) * k, null);
        return false;
      }
      if (c.s > this.progress) this.progress = Math.min(L.total, c.s);
    }
    this.updateCheckpoint(L);
    return true;
  };

  MazeMode.prototype.updateCheckpoint = function (L) {
    for (var i = L.checkpoints.length - 1; i > this.checkpoint; i--) {
      if (this.progress >= L.checkpoints[i].s) {
        this.checkpoint = i;
        var cp = L.checkpoints[i];
        this.addPopup(cp.x, cp.y - L.half - 14, 'CHECK', this.config.colors.check, 1.0);
        break;
      }
    }
  };

  MazeMode.prototype.checkGoal = function (L) {
    if (this.progress < L.total - L.half * 0.5) return false;
    var g = this.game;
    var cfg = this.config;
    this.cleared += 1;
    this.banked += 100 * cfg.score.percent + cfg.score.clear;
    this.progress = 0;
    this.checkpoint = 0;
    this.armed = false;
    this.clearCoils();
    g.spawnExplosion(L.goal.x, L.goal.y, 50, [cfg.colors.goal, [255, 255, 255], cfg.colors.wire], 1);
    g.flash = Math.max(g.flash, 0.35);

    if (this.cleared >= this.courseCount()) {
      // 全コースを抜けた。残り時間と残りの回数をボーナスにする
      this.allClear = true;
      this.banked += Math.ceil(this.remaining()) * cfg.score.timeBonus + this.lives * cfg.score.lifeBonus;
      this.score = this.banked;
      g.score = this.score;
      g.endRun('clear');
      return true;
    }
    this.courseIndex += 1;
    var next = this.layout();
    this.addPopup(L.goal.x, L.goal.y - L.half - 16, 'COURSE CLEAR +' + cfg.score.clear, [255, 255, 255], 1.6);
    this.addPopup(next.start.x, next.start.y - next.half - 16, 'NEXT START', cfg.colors.start, 1.6);
    return true;
  };

  // ビリッ。回数を減らし、チェックポイントからやり直させる
  MazeMode.prototype.shock = function (x, y, coil) {
    var g = this.game;
    var cfg = this.config;
    this.armed = false;
    this.rearmTimer = cfg.rearmDelay;
    this.shocks += 1;
    this.lives = Math.max(0, this.lives - 1);
    this.shockFlash = 1;
    this.lastShock = { x: x, y: y, coil: coil ? coil.id : null, time: this.time };
    g.spawnExplosion(x, y, 34, [cfg.colors.wire, [255, 255, 255], g.config.colors.cyan], 0.8);
    g.flash = Math.max(g.flash, 0.5);
    g.shake = Math.max(g.shake, 0.25);
    this.addPopup(x, y - 22, 'ビリッ!', cfg.colors.wire, 1.0);
    if (this.lives <= 0) {
      g.triggerGameOver(coil, x, y);
      return;
    }
    this.clearCoils();
  };

  // 飛んでいるコイルを片付ける（やり直しの直後にいきなり当たらないように）
  MazeMode.prototype.clearCoils = function () {
    var g = this.game;
    for (var i = 0; i < g.coils.length; i++) {
      var c = g.coils[i];
      var pal = g.config.coil.palettes[c.palette];
      g.spawnExplosion(c.x, c.y, 8, [pal ? pal.rgb : [255, 255, 255], [255, 255, 255], [255, 255, 255]], 0.4);
    }
    g.coils.length = 0;
  };

  // ---------------------------------------------------------------------
  // コイルの出現（外から、プレイヤーを狙って飛んでくる）
  // ---------------------------------------------------------------------
  MazeMode.prototype.coilParams = function () {
    var d = this.difficulty;
    var step = this.config.courseStep;
    var k = Math.min(this.courseIndex, this.courseCount() - 1);
    return {
      interval: d.coilInterval * Math.max(0.5, 1 - step.interval * k),
      speed: d.coilSpeed * (1 + step.speed * k),
      maxCoils: Math.round(d.maxCoils),
      pairChance: d.pairChance
    };
  };

  MazeMode.prototype.updateCoilSpawn = function (h) {
    var g = this.game;
    var params = this.coilParams();
    this.coilTimer -= h;
    if (this.coilTimer > 0) return;
    if (g.coils.length >= params.maxCoils) {
      this.coilTimer = 0.2;
      return;
    }
    var first = this.spawnCoil(params, null);
    if (!first) {
      this.coilTimer = 0.1;
      return;
    }
    if (g.coils.length < params.maxCoils && g.rng() < params.pairChance) {
      var second = this.spawnCoil(params, first.edge);
      if (second) {
        this.pairs += 1;
        first.pair = second.id;
        second.pair = first.id;
      }
    }
    this.coilTimer = Math.max(0.3, params.interval * U.randRange(g.rng, 0.8, 1.2));
  };

  // avoidEdge を渡すと、その辺以外から出す（2個同時のとき）
  MazeMode.prototype.spawnCoil = function (params, avoidEdge) {
    var g = this.game;
    var factors = g.getScreenFactors();
    for (var attempt = 0; attempt < 6; attempt++) {
      var coil = g.spawner.createCoil({
        width: g.width,
        height: g.height,
        player: g.player,
        coils: g.coils,
        speedMultiplier: params.speed,
        sizeScale: factors.sizeScale,
        baseSpeed: factors.baseSpeed
      });
      if (!coil) return null;
      if (avoidEdge && coil.edge === avoidEdge) continue;
      coil.id = g.nextCoilId++;
      g.coils.push(coil);
      g.stats.spawned++;
      return coil;
    }
    return null;
  };

  // ---------------------------------------------------------------------
  // 表示用
  // ---------------------------------------------------------------------
  MazeMode.prototype.addPopup = function (x, y, text, rgb, life) {
    this.popups.push({ x: x, y: y, text: text, rgb: rgb, life: life, maxLife: life });
    if (this.popups.length > 30) this.popups.shift();
  };

  MazeMode.prototype.updatePopups = function (h) {
    var write = 0;
    for (var i = 0; i < this.popups.length; i++) {
      var pp = this.popups[i];
      pp.life -= h;
      pp.y -= 26 * h;
      if (pp.life > 0) this.popups[write++] = pp;
    }
    this.popups.length = write;
  };

  DC.MazeMode = MazeMode;
})(typeof window !== 'undefined' ? window : globalThis);
