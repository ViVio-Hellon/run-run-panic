/*
 * DODGE CHAOS - コイル梱包ライン（PACKING LINE モード）の処理
 *
 * 右から左へ流れるラインに、コイルが1つずつ入ってくる。各工程で止まったコイルは、
 * その工程をクリックすると作業が進む。
 *
 *   ① 緑  1周      … コイルを1回転させる（梱包材を巻く）
 *   ② 黄  計量     … 重さを量る
 *   ③ 黒  吊り上げ … クレーンで吊り上げてパレットに乗せる
 *   ④ 赤  出荷     … 通過したら出荷。得点
 *
 * その間、周りからコイルがラインのコイルを狙って飛んでくる。プレイヤーは自分から
 * 当たりに行って壊し、ラインのコイルを守る。守れなかった回数が上限に達したら終了。
 *
 * ラインのコイルの位置は画面の幅に対する割合（u）で持つので、画面の大きさが
 * 変わっても工程との位置関係は崩れない。ここは描画をしない（line-renderer.js が描く）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;

  var STAGE = { WRAP: 0, WEIGH: 1, CRANE: 2, SHIP: 3, DONE: 4 };

  // キーフレームの間を直線で補間する（t 以外の数値の項目すべて）
  function interpolate(keys, time) {
    var t = time > 0 ? time : 0;
    var a = keys[keys.length - 1];
    var b = a;
    var f = 0;
    for (var i = 0; i < keys.length - 1; i++) {
      if (t < keys[i + 1].t) {
        a = keys[i];
        b = keys[i + 1];
        f = (t - a.t) / (b.t - a.t);
        break;
      }
    }
    var out = {};
    for (var key in a) {
      if (key !== 't') out[key] = a[key] + (b[key] - a[key]) * f;
    }
    out.intensity = Math.min(1, t / keys[keys.length - 1].t);
    return out;
  }

  // クレーンの吊り上げ高さ（作業の進み具合 0〜1 → 0〜1）。上げて、止めて、下ろす
  function craneLift(work) {
    if (work < 0.35) return work / 0.35;
    if (work < 0.6) return 1;
    return Math.max(0, (1 - work) / 0.4);
  }

  function LineMode(game) {
    this.game = game;
    this.config = game.config.line;
    this.reset();
  }

  LineMode.STAGE = STAGE;
  LineMode.interpolate = interpolate;
  LineMode.craneLift = craneLift;

  LineMode.prototype.reset = function () {
    this.products = [];
    this.popups = [];
    this.score = 0;
    this.shipped = 0;
    this.destroyed = 0;
    this.lives = this.config.lives;
    this.time = 0;
    this.nextId = 1;
    this.productTimer = this.config.firstProductDelay;
    this.enemyTimer = this.config.firstEnemyDelay;
    this.difficulty = interpolate(this.config.keyframes, 0);
  };

  // ---------------------------------------------------------------------
  // 配置（画面の大きさから毎回求める）
  // ---------------------------------------------------------------------
  LineMode.prototype.layout = function () {
    var c = this.config;
    var w = this.game.width;
    var h = this.game.height;
    var band = U.clamp(h * c.bandRatio, c.bandMin, c.bandMax);
    return {
      width: w,
      height: h,
      y: Math.round(h * c.lineY),
      band: band,
      r: Math.max(12, Math.round(band * c.productRadiusRatio)),
      speed: U.clamp(w * c.speedRatio, c.speedMin, c.speedMax)
    };
  };

  LineMode.prototype.stationX = function (index, L) {
    return this.config.stations[index].u * (L || this.layout()).width;
  };

  // クリックを受け付ける範囲（クレーンの高さまで含めて広めにとる）
  LineMode.prototype.stationRect = function (index, L) {
    var lay = L || this.layout();
    var cx = this.stationX(index, lay);
    var half = Math.max(lay.r * 1.6, 46);
    var top = lay.y - lay.band * 1.5;
    return { x: cx - half, y: top, w: half * 2, h: lay.y + lay.band * 0.8 - top };
  };

  LineMode.prototype.productPosition = function (p, L) {
    var lay = L || this.layout();
    return { x: p.u * lay.width, y: lay.y - p.lift * lay.r * this.config.liftRatio, r: lay.r };
  };

  LineMode.prototype.waitingAt = function (index) {
    for (var i = 0; i < this.products.length; i++) {
      var p = this.products[i];
      if (p.stage === index && p.status === 'waiting') return p;
    }
    return null;
  };

  LineMode.prototype.workingAt = function (index) {
    for (var i = 0; i < this.products.length; i++) {
      var p = this.products[i];
      if (p.stage === index && p.status === 'working') return p;
    }
    return null;
  };

  // ---------------------------------------------------------------------
  // 更新（Game.update から細かい刻みで呼ばれる）
  // ---------------------------------------------------------------------
  LineMode.prototype.step = function (h) {
    var g = this.game;
    g.time += h;
    this.time = g.time;
    this.difficulty = interpolate(this.config.keyframes, this.time);
    g.difficulty = { phase: 0, intensity: this.difficulty.intensity, maxCoils: Math.round(this.difficulty.maxEnemies) };

    var L = this.layout();
    g.updatePlayer(h);
    this.updateProducts(h, L);
    this.updateProductSpawn(h, L);
    this.updateEnemySpawn(h, L);
    g.updateCoils(h);
    this.checkCollisions(L);
    this.updatePopups(h);
    g.score = this.score;
  };

  LineMode.prototype.updateProducts = function (h, L) {
    var c = this.config;
    var du = (L.speed * h) / L.width;
    var gapU = (L.r * c.gapRatio) / L.width;
    var shipU = c.stations[STAGE.SHIP].u;
    var aheadU = -Infinity;

    this.products.sort(function (a, b) {
      return a.u - b.u;
    });

    for (var i = 0; i < this.products.length; i++) {
      var p = this.products[i];
      if (p.status === 'working') {
        this.work(p, h);
      } else if (p.status === 'moving') {
        var stop = p.stage < STAGE.SHIP ? c.stations[p.stage].u : -Infinity;
        var next = Math.min(p.u, Math.max(p.u - du, stop, aheadU + gapU));
        p.u = next;
        if (p.stage < STAGE.SHIP && next <= stop + 1e-9) {
          p.u = stop;
          p.status = 'waiting';
          p.waitSince = this.time;
        } else if (p.stage === STAGE.SHIP && p.u <= shipU) {
          this.ship(p, L);
        }
      }
      aheadU = p.u;
    }

    // 出荷して画面の外へ出たものを片付ける
    var limit = -(L.r * 3) / L.width;
    var write = 0;
    for (var k = 0; k < this.products.length; k++) {
      if (this.products[k].u >= limit) this.products[write++] = this.products[k];
    }
    this.products.length = write;
  };

  LineMode.prototype.work = function (p, h) {
    var station = this.config.stations[p.stage];
    var dw = h / station.workTime;
    p.work = Math.min(1, p.work + dw);
    if (station.key === 'wrap') {
      p.angle = p.angleStart + TAU * p.work; // ちょうど1周
    } else if (station.key === 'crane') {
      p.lift = craneLift(p.work);
      if (p.work >= 0.5) p.pallet = true; // 吊り上げている間にパレットを差し込む
    }
    if (p.work < 1) return;

    if (station.key === 'wrap') {
      p.wrapped = true;
      p.angle = p.angleStart;
    } else if (station.key === 'weigh') {
      p.weight = Math.round(U.randRange(this.game.rng, this.config.weightMin, this.config.weightMax) * 10) / 10;
      // はかりの表示器（台の上）と重ならない高さから出す
      this.popup(p, p.weight.toFixed(1) + ' t', this.config.stations[p.stage].rgb, 2.8);
    } else if (station.key === 'crane') {
      p.lift = 0;
      p.pallet = true;
    }
    p.stage += 1;
    p.status = 'moving';
    p.work = 0;
  };

  LineMode.prototype.ship = function (p, L) {
    var c = this.config;
    p.stage = STAGE.DONE;
    this.shipped += 1;
    this.score += c.score.ship;
    var pos = this.productPosition(p, L);
    this.addPopup(pos.x, pos.y - L.r * 1.6, '+' + c.score.ship + ' 出荷', [255, 255, 255], 1.2);
    this.game.spawnExplosion(pos.x, pos.y, 18, [[255, 80, 100], [255, 255, 255], [90, 170, 255]], 0.6);
  };

  LineMode.prototype.updateProductSpawn = function (h, L) {
    var c = this.config;
    this.productTimer -= h;
    if (this.productTimer > 0) return;
    var gapU = (L.r * c.gapRatio) / L.width;
    var entryU = 1 + L.r / L.width;
    var last = -Infinity;
    for (var i = 0; i < this.products.length; i++) last = Math.max(last, this.products[i].u);
    if (this.products.length >= c.maxProducts || last > entryU - gapU) {
      this.productTimer = 0.4; // 入口が詰まっている。空いたら入れる
      return;
    }
    this.products.push({
      id: this.nextId++,
      u: entryU,
      stage: STAGE.WRAP,
      status: 'moving',
      work: 0,
      angleStart: this.game.rng() * TAU,
      angle: 0,
      lift: 0,
      pallet: false,
      wrapped: false,
      weight: null,
      waitSince: 0
    });
    var p = this.products[this.products.length - 1];
    p.angle = p.angleStart;
    this.productTimer = this.difficulty.productInterval;
  };

  // 狙う相手：画面に入っているラインのコイルから1つ。いなければラインの中央
  LineMode.prototype.pickTarget = function (L) {
    var candidates = [];
    for (var i = 0; i < this.products.length; i++) {
      var p = this.products[i];
      var x = p.u * L.width;
      if (p.stage < STAGE.DONE && x > L.r && x < L.width - L.r) candidates.push(p);
    }
    if (!candidates.length) return { x: L.width * 0.5, y: L.y };
    var target = candidates[Math.floor(this.game.rng() * candidates.length)];
    return this.productPosition(target, L);
  };

  LineMode.prototype.updateEnemySpawn = function (h, L) {
    var g = this.game;
    this.enemyTimer -= h;
    if (this.enemyTimer > 0) return;
    if (g.coils.length >= Math.round(this.difficulty.maxEnemies)) {
      this.enemyTimer = 0.2;
      return;
    }
    var target = this.pickTarget(L);
    var factors = g.getScreenFactors();
    var coil = g.spawner.createCoil({
      width: L.width,
      height: L.height,
      player: target,
      coils: g.coils,
      speedMultiplier: this.difficulty.enemySpeed,
      sizeScale: factors.sizeScale,
      baseSpeed: factors.baseSpeed
    });
    if (!coil) {
      this.enemyTimer = 0.1;
      return;
    }
    coil.id = g.nextCoilId++;
    g.coils.push(coil);
    g.stats.spawned++;
    this.enemyTimer = Math.max(0.15, this.difficulty.enemyInterval * U.randRange(g.rng, 0.75, 1.25));
  };

  // ---------------------------------------------------------------------
  // 当たり判定
  // ---------------------------------------------------------------------
  function enemyDistSq(enemy, x, y, depth) {
    return U.distSqPointSegment(x, y, enemy.x, enemy.y, enemy.x + enemy.r * depth.x, enemy.y + enemy.r * depth.y);
  }

  LineMode.prototype.checkCollisions = function (L) {
    var g = this.game;
    var cc = g.config.coil;
    var depth = { x: cc.depthX, y: cc.depthY };
    var player = g.player;
    for (var i = g.coils.length - 1; i >= 0; i--) {
      var enemy = g.coils[i];
      var reach = enemy.r * cc.hitboxScale + this.config.interceptRadius;
      // プレイヤーが当たりに行った → 壊す
      if (enemyDistSq(enemy, player.x, player.y, depth) < reach * reach) {
        this.destroyEnemy(i);
        continue;
      }
      // ラインのコイルに当たった → そのコイルはだめになる
      for (var k = 0; k < this.products.length; k++) {
        var p = this.products[k];
        if (p.stage >= STAGE.DONE) continue;
        var pos = this.productPosition(p, L);
        var hit = enemy.r * cc.hitboxScale + pos.r * 0.85;
        if (enemyDistSq(enemy, pos.x, pos.y, depth) < hit * hit) {
          this.hitProduct(k, i, pos);
          break;
        }
      }
      if (g.state !== 'playing') return;
    }
  };

  LineMode.prototype.destroyEnemy = function (index) {
    var g = this.game;
    var enemy = g.coils[index];
    g.coils.splice(index, 1);
    this.destroyed += 1;
    this.score += this.config.score.destroy;
    var rgb = g.config.coil.palettes[enemy.palette] ? g.config.coil.palettes[enemy.palette].rgb : [255, 255, 255];
    g.spawnExplosion(enemy.x, enemy.y, 22, [rgb, [255, 255, 255], g.config.colors.cyan], 0.7);
    this.addPopup(enemy.x, enemy.y - enemy.r, '+' + this.config.score.destroy, [255, 255, 255], 0.8);
  };

  LineMode.prototype.hitProduct = function (productIndex, enemyIndex, pos) {
    var g = this.game;
    var enemy = g.coils[enemyIndex];
    g.coils.splice(enemyIndex, 1);
    this.products.splice(productIndex, 1);
    this.lives = Math.max(0, this.lives - 1);
    this.addPopup(pos.x, pos.y - pos.r * 1.4, 'NG', [255, 70, 90], 1.2);
    g.spawnExplosion(pos.x, pos.y, 40, [[255, 70, 90], [255, 255, 255], [90, 170, 255]], 1);
    g.flash = Math.max(g.flash, 0.6);
    g.shake = Math.max(g.shake, 0.25);
    if (this.lives <= 0) g.triggerGameOver(enemy, pos.x, pos.y);
  };

  // ---------------------------------------------------------------------
  // クリック（止まっている工程をクリックすると作業が進む）
  // ---------------------------------------------------------------------
  LineMode.prototype.click = function (x, y) {
    var L = this.layout();
    for (var i = 0; i < STAGE.SHIP; i++) {
      var rect = this.stationRect(i, L);
      if (x < rect.x || x > rect.x + rect.w || y < rect.y || y > rect.y + rect.h) continue;
      var p = this.waitingAt(i);
      if (!p) {
        if (!this.workingAt(i)) this.addPopup(x, y - 12, 'コイル待ち', [150, 165, 200], 0.6);
        return false;
      }
      p.status = 'working';
      p.work = 0;
      return true;
    }
    return false;
  };

  // ---------------------------------------------------------------------
  // 得点などの表示
  // ---------------------------------------------------------------------
  LineMode.prototype.addPopup = function (x, y, text, rgb, life) {
    this.popups.push({ x: x, y: y, text: text, rgb: rgb, life: life, maxLife: life });
    if (this.popups.length > 30) this.popups.shift();
  };

  LineMode.prototype.popup = function (p, text, rgb, rise) {
    var pos = this.productPosition(p);
    this.addPopup(pos.x, pos.y - pos.r * (rise || 1.5), text, rgb, 1.0);
  };

  LineMode.prototype.updatePopups = function (h) {
    var write = 0;
    for (var i = 0; i < this.popups.length; i++) {
      var pp = this.popups[i];
      pp.life -= h;
      pp.y -= 26 * h;
      if (pp.life > 0) this.popups[write++] = pp;
    }
    this.popups.length = write;
  };

  DC.LineMode = LineMode;
})(typeof window !== 'undefined' ? window : globalThis);
