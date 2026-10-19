/*
 * DODGE CHAOS - フォークリフト運搬（FORKLIFT モード）の処理
 *
 * フォークリフトはマウスのカーソルへ向かって走る。フォークの先からカーソルまでが遠いほど速く、
 * 近いほど遅い（カーソルで先導して誘導する）。向きを大きく変えるときは自然に減速する。
 * コイルや出荷口にカーソルを置いておけば、近づくにつれて遅くなり、そのまま差せる・置ける。
 *
 *   1. 左の置き場のコイルに、ゆっくり正面から近づいてフォークを差す → 持ち上げる
 *   2. 光っている出荷口へ運ぶ。運んでいる間は速さを「適正」に保つ
 *        速すぎる → 荷崩れメーターが増える（満タンでコイルが落ちる）
 *        遅すぎる → 納期メーターが増える（満タンで納期遅れ）
 *      置き場の前と出荷口の前は、ゆっくりでよい（減速して置くため）
 *   3. 出荷口に、ゆっくり入れると下ろして出荷。適正速度で走れた割合がボーナスになる
 *
 * コイルが重いほど適正速度は遅く、幅も狭い。出荷するたびに幅が少しずつ狭まる。
 * ミス（運搬事故・納期遅れ）3回、または制限時間（梱包ラインと共通の 1〜5分）で終わり。
 *
 * 事故は程度で4つに分ける（軽い順）。
 *   課内処理   … 軽い接触。速いまま差そうとした・置こうとしたときも         −10点
 *   微小災害   … 強い衝突                                                    −50点
 *   重大ヒヤリ … 荷崩れメーターが8割を超えた（落ちる寸前）／空荷で激突      −100点
 *                その荷は、出荷しても適正ボーナスなし
 *   運搬事故   … コイルを落とした（荷崩れメーター満タン／運搬中に激突）     −200点・ミス
 *
 * 床の配置は床の範囲に対する割合で持ち、距離と速さは画面の大きさに合わせて伸縮する
 * （どの画面でも、かかる時間と操作の感覚がそろうように）。ここは描画をしない。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;

  // 角度の差を -π〜π にそろえる
  function angleDiff(a, b) {
    var d = (a - b) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return d;
  }

  /*
   * 床の配置を画面の大きさから求める。
   * 返す値: { s(伸縮率), floor, yard, slots, docks, racks, pillars, coilR, zone, ... }
   */
  function buildLayout(cfg, width, height) {
    var left = cfg.marginSide;
    var top = cfg.marginTop;
    var fw = Math.max(120, width - cfg.marginSide * 2);
    var fh = Math.max(120, height - cfg.marginTop - cfg.marginBottom);
    var s = U.clamp(Math.min(fw, fh) / 600, cfg.scaleMin, cfg.scaleMax);
    function P(u, v) {
      return { x: left + u * fw, y: top + v * fh };
    }
    function R(r) {
      return { x: left + r.x * fw, y: top + r.y * fh, w: r.w * fw, h: r.h * fh };
    }
    var L = {
      s: s,
      floor: { x: left, y: top, w: fw, h: fh },
      yard: R(cfg.yard),
      slots: cfg.coilSlots.map(function (p) {
        return P(p[0], p[1]);
      }),
      docks: cfg.docks.map(function (p) {
        var c = P(p[0], p[1]);
        var w = cfg.dockSize[0] * fw;
        var h = Math.min(cfg.dockSize[1] * fh, 120 * s);
        return { x: c.x - w / 2, y: c.y - h / 2, w: w, h: h, cx: c.x, cy: c.y };
      }),
      racks: cfg.racks.map(R),
      hazard: cfg.hazard ? R(cfg.hazard) : null,
      stacks: (cfg.stacks || []).map(R),
      fences: (cfg.fences || []).map(R),
      special: cfg.hazard ? cfg.specialDock : -1,
      pillars: cfg.pillars.map(function (p) {
        var c = P(p[0], p[1]);
        return { x: c.x, y: c.y, r: cfg.pillarRadius * s };
      }),
      coilR: Math.round(19 * s),
      hitR: cfg.hitRadius * s,
      nose: (cfg.bodyLength / 2 + cfg.forkLength) * s, // 車体の中心からフォークの先まで
      zone: cfg.zoneRadius * s
    };
    // ぶつかる四角（棚・荷の山・柵）
    L.walls = L.racks.concat(L.stacks, L.fences);
    return L;
  }

  function ForkliftMode(game) {
    this.game = game;
    this.config = game.config.forklift;
    this.timeLimitMinutes = game.config.line ? game.config.line.timeLimitDefault : 3;
    this.layoutCache = null;
    this.reset();
  }

  ForkliftMode.buildLayout = buildLayout;
  ForkliftMode.angleDiff = angleDiff;

  ForkliftMode.bestKey = function (config, minutes) {
    return config.storageKey + '.' + minutes + 'm';
  };

  ForkliftMode.prototype.setTimeLimit = function (minutes) {
    this.timeLimitMinutes = minutes;
    this.timeLimit = minutes * 60;
    return minutes;
  };

  ForkliftMode.prototype.remaining = function () {
    return Math.max(0, this.timeLimit - this.time);
  };

  ForkliftMode.prototype.layout = function () {
    var g = this.game;
    var c = this.layoutCache;
    if (c && c.w === g.width && c.h === g.height) return c.L;
    var L = buildLayout(this.config, g.width, g.height);
    var old = c ? c.L : null;
    this.layoutCache = { w: g.width, h: g.height, L: L };
    if (old && this.truck) this.rescale(old, L);
    return L;
  };

  // 画面の大きさが変わったら、車体の位置を床に対する割合で移す
  ForkliftMode.prototype.rescale = function (from, to) {
    var t = this.truck;
    var u = (t.x - from.floor.x) / from.floor.w;
    var v = (t.y - from.floor.y) / from.floor.h;
    t.x = to.floor.x + u * to.floor.w;
    t.y = to.floor.y + v * to.floor.h;
    t.v *= to.s / from.s;
  };

  ForkliftMode.prototype.reset = function () {
    this.time = 0;
    this.timeLimit = this.timeLimitMinutes * 60;
    this.lives = this.config.lives;
    this.score = 0;
    this.delivered = 0;
    this.specialDelivered = 0; // そのうち高得点の出荷口へ出した数
    this.unloadAt = -1;
    this.misses = { drop: 0, late: 0 };
    this.accidents = { internal: 0, minor: 0, nearMiss: 0, accident: 0 };
    this.banner = null; // 画面上部に出す事故の知らせ
    this.bumps = 0;
    this.nextId = 1;
    this.popups = [];
    this.load = null; // 運んでいるコイル
    this.target = -1; // 出荷口の番号
    this.lastDock = -1;
    this.flashMiss = 0;
    var L = this.layout();
    // 置き場のコイル（取ったら少しして補充する）
    this.coils = [];
    for (var i = 0; i < L.slots.length; i++) this.coils.push(this.newCoil(i));
    var start = { x: L.floor.x + L.floor.w * 0.22, y: L.floor.y + L.floor.h * 0.5 };
    this.truck = { x: start.x, y: start.y, heading: Math.PI, v: 0, state: 'drive', timer: 0, steer: 0 };
  };

  ForkliftMode.prototype.newCoil = function (slot) {
    var c = this.config;
    var w = Math.round(U.randRange(this.game.rng, c.weightMin, c.weightMax) * 10) / 10;
    return { id: this.nextId++, slot: slot, weight: w, refill: 0, angle: this.game.rng() * TAU };
  };

  // コイルの重さと、これまでの出荷数から決まる適正速度（px/秒）
  ForkliftMode.prototype.band = function (weight, L) {
    var c = this.config;
    var lay = L || this.layout();
    var t = U.clamp((weight - c.weightMin) / (c.weightMax - c.weightMin), 0, 1);
    var min = U.lerp(c.bandLight.min, c.bandHeavy.min, t);
    var max = U.lerp(c.bandLight.max, c.bandHeavy.max, t);
    var f = Math.max(c.bandNarrowMin, 1 - c.bandNarrowPerDelivery * this.delivered);
    var mid = (min + max) / 2;
    var half = ((max - min) / 2) * f;
    return { min: (mid - half) * lay.s, max: (mid + half) * lay.s };
  };

  // フォークの先からこの距離にカーソルを置くと、この速さになる（画面で輪として案内する）
  ForkliftMode.prototype.distanceFor = function (speed, L) {
    var c = this.config;
    var lay = L || this.layout();
    return c.deadZone * lay.s + speed / c.followGain;
  };

  ForkliftMode.prototype.nosePoint = function (L) {
    var t = this.truck;
    var lay = L || this.layout();
    return { x: t.x + Math.cos(t.heading) * lay.nose, y: t.y + Math.sin(t.heading) * lay.nose };
  };

  // ---------------------------------------------------------------------
  // 更新（Game.update から細かい刻みで呼ばれる）
  // ---------------------------------------------------------------------
  ForkliftMode.prototype.step = function (h) {
    var g = this.game;
    this.time += h;
    g.time = this.time;
    g.difficulty = { phase: 0, intensity: Math.min(1, this.delivered / 15), maxCoils: 0 };
    var L = this.layout();
    var t = this.truck;

    if (t.state === 'drive') {
      this.drive(h, L);
      this.collide(L);
      if (this.load) {
        this.updateMeters(h, L);
        if (g.state === 'playing' && this.load && t.state === 'drive') this.tryUnload(L);
      } else {
        this.tryPickup(L);
      }
    } else {
      t.v = 0;
      t.timer -= h;
      if (t.timer <= 0) this.finishHandling(L);
    }

    this.refill(h);
    this.updatePopups(h);
    if (this.flashMiss > 0) this.flashMiss = Math.max(0, this.flashMiss - h * 2);
    if (this.banner) {
      this.banner.life -= h;
      if (this.banner.life <= 0) this.banner = null;
    }
    g.score = this.score;
    if (g.state === 'playing' && this.time >= this.timeLimit) {
      this.time = this.timeLimit;
      g.time = this.timeLimit;
      g.endRun('timeup');
    }
  };

  // カーソルへ向かって走る。フォークの先から遠いほど速く、向きを大きく変えるときは遅く
  ForkliftMode.prototype.drive = function (h, L) {
    var c = this.config;
    var t = this.truck;
    var p = this.game.pointer;
    var dx = p.x - t.x;
    var dy = p.y - t.y;
    var nose = this.nosePoint(L);
    var dist = Math.hypot(p.x - nose.x, p.y - nose.y);
    var vmax = c.maxSpeed * L.s;
    var dead = c.deadZone * L.s;
    var diff = 0;
    var target = 0;
    t.steer = 0;
    // カーソルが車体の上（フォークの先より手前）にあるときは止まって待つ
    if (p.known && Math.sqrt(dx * dx + dy * dy) > L.nose * 0.6) {
      diff = angleDiff(Math.atan2(dy, dx), t.heading);
      var rate = U.lerp(c.turnSlow, c.turnFast, U.clamp(t.v / vmax, 0, 1));
      var turn = U.clamp(diff, -rate * h, rate * h);
      t.heading += turn;
      t.steer = turn / Math.max(1e-6, rate * h);
      target = U.clamp((dist - dead) * c.followGain, 0, vmax);
      // 横や後ろへは、向きを変えてから（向きのずれが大きいほど遅く、90度以上なら止まって回る）
      target *= Math.max(0, Math.cos(Math.min(Math.abs(diff), Math.PI / 2)));
    }
    if (target > t.v) t.v = Math.min(target, t.v + c.accel * L.s * h);
    else t.v = Math.max(target, t.v - c.brake * L.s * h);
    t.x += Math.cos(t.heading) * t.v * h;
    t.y += Math.sin(t.heading) * t.v * h;
  };

  /*
   * 壁・棚・柱・置き場のコイルとの当たり。めり込んだ分は押し戻す。
   * 正面からぶつかったら止まり（速ければ「ガツン」）、かすめただけなら壁に沿って滑る
   * （少しこすっただけで止まると、誘導しにくいため）。
   */
  ForkliftMode.prototype.collide = function (L) {
    var t = this.truck;
    var r = L.hitR;
    var f = L.floor;
    var hx = Math.cos(t.heading);
    var hy = Math.sin(t.heading);
    var into = 0; // 進む向きが、壁へどれだけまっすぐ向いているか（0〜1）
    var touched = false;
    function contact(nx, ny) {
      touched = true;
      into = Math.max(into, -(hx * nx + hy * ny));
    }
    if (t.x < f.x + r) contact(1, 0);
    if (t.x > f.x + f.w - r) contact(-1, 0);
    if (t.y < f.y + r) contact(0, 1);
    if (t.y > f.y + f.h - r) contact(0, -1);
    t.x = U.clamp(t.x, f.x + r, f.x + f.w - r);
    t.y = U.clamp(t.y, f.y + r, f.y + f.h - r);
    var i;
    var n;
    for (i = 0; i < L.walls.length; i++) {
      var k = L.walls[i];
      n = pushOut(t, U.clamp(t.x, k.x, k.x + k.w), U.clamp(t.y, k.y, k.y + k.h), r);
      if (n) contact(n.x, n.y);
    }
    for (i = 0; i < L.pillars.length; i++) {
      var pl = L.pillars[i];
      n = pushOut(t, pl.x, pl.y, pl.r + r);
      if (n) contact(n.x, n.y);
    }
    for (i = 0; i < this.coils.length; i++) {
      var co = this.coils[i];
      if (co.refill > 0) continue;
      var sp = L.slots[co.slot];
      n = pushOut(t, sp.x, sp.y, L.coilR + r);
      if (n) contact(n.x, n.y);
    }
    if (!touched || into <= 0) return;
    // 速くぶつかったら事故（程度で区分）。ほぼ正面なら、じわじわ進む速さまで落とす
    // （角なら押し戻しで回り込める。0 にすると、角に向いたまま動けなくなる）。
    // 斜めなら、押し戻しだけで壁に沿って滑る
    if (t.v * into > this.config.bumpSpeed * L.s) this.bump(L, t.v * into);
    else if (into > HEAD_ON) t.v = Math.min(t.v, this.config.bumpSpeed * 0.5 * L.s);
  };

  var HEAD_ON = 0.7; // 壁に対してこれよりまっすぐ（約45度以内）なら正面とみなす

  // 円 (cx,cy) から r 以内にめり込んでいたら押し戻し、押し戻した向き（単位ベクトル）を返す
  function pushOut(t, cx, cy, r) {
    var dx = t.x - cx;
    var dy = t.y - cy;
    var d2 = dx * dx + dy * dy;
    if (d2 >= r * r) return null;
    var d = Math.sqrt(d2);
    if (d < 1e-6) {
      // 中心が棚の中に入った（ほぼ起きない）。進んできた向きの逆へ戻す
      t.x -= Math.cos(t.heading) * r;
      t.y -= Math.sin(t.heading) * r;
      return { x: -Math.cos(t.heading), y: -Math.sin(t.heading) };
    }
    t.x = cx + (dx / d) * r;
    t.y = cy + (dy / d) * r;
    return { x: dx / d, y: dy / d };
  }

  // ぶつかった速さ（px/秒）から事故の区分を決める。null は事故にならない軽さ
  ForkliftMode.prototype.classifyImpact = function (impact, loaded, L) {
    var c = this.config;
    var s = (L || this.layout()).s;
    if (impact <= c.bumpSpeed * s) return null;
    if (impact >= c.crashImpact * s) return loaded ? 'accident' : 'nearMiss';
    if (impact >= c.minorImpact * s) return 'minor';
    return 'internal';
  };

  // 止まる。impact（ぶつかった速さ）が大きければ、程度に応じた事故にする
  ForkliftMode.prototype.bump = function (L, impact) {
    var t = this.truck;
    var hit = impact === undefined ? t.v : impact;
    t.v = 0;
    var kind = this.classifyImpact(hit, !!this.load, L);
    if (!kind) return null;
    this.bumps += 1;
    this.game.shake = Math.max(this.game.shake, kind === 'internal' ? 0.1 : 0.2);
    if (kind === 'accident') {
      this.miss('drop', L, '運搬中に激突');
      return kind;
    }
    var detail = { internal: '軽い接触', minor: '強い衝突', nearMiss: '空荷で激突' }[kind];
    this.report(kind, detail, L);
    if (this.load) {
      this.load.wobble = Math.min(1, this.load.wobble + this.config.accidents[kind].wobble);
    }
    return kind;
  };

  // 事故を記録して、減点し、知らせる
  ForkliftMode.prototype.report = function (kind, detail, L) {
    var a = this.config.accidents[kind];
    var lay = L || this.layout();
    var t = this.truck;
    this.accidents[kind] += 1;
    this.score = Math.max(0, this.score - a.penalty);
    this.banner = { kind: kind, label: a.label, detail: detail, penalty: a.penalty, rgb: a.rgb, life: 1.8, maxLife: 1.8 };
    this.lastAccident = { kind: kind, detail: detail, time: this.time };
    this.addPopup(t.x, t.y - 40 * lay.s, a.label + ' −' + a.penalty, a.rgb, 1.1);
  };

  // ---------------------------------------------------------------------
  // 荷役
  // ---------------------------------------------------------------------
  ForkliftMode.prototype.tryPickup = function (L) {
    var c = this.config;
    var t = this.truck;
    var nose = this.nosePoint(L);
    for (var i = 0; i < this.coils.length; i++) {
      var co = this.coils[i];
      if (co.refill > 0) continue;
      var sp = L.slots[co.slot];
      var d = Math.hypot(nose.x - sp.x, nose.y - sp.y);
      var reach = c.pickupReach * L.s + L.coilR * 0.6;
      if (d > reach) continue;
      var aim = Math.abs(angleDiff(Math.atan2(sp.y - t.y, sp.x - t.x), t.heading));
      if (aim > c.pickupAngle) continue;
      if (t.v > c.pickupSpeed * L.s) {
        // 速すぎる。差せずにぶつかって、フォークが届かない所まで押し戻される
        this.addPopup(sp.x, sp.y - L.coilR - 18, 'ゆっくり!', [255, 255, 255], 0.8);
        this.bump(L, t.v);
        var back = reach - d + 10 * L.s;
        t.x -= Math.cos(t.heading) * back;
        t.y -= Math.sin(t.heading) * back;
        return false;
      }
      t.state = 'lift';
      t.timer = c.handleTime;
      t.v = 0;
      this.coils.splice(i, 1);
      this.load = {
        id: co.id,
        slot: co.slot,
        weight: co.weight,
        angle: co.angle,
        band: this.band(co.weight, L),
        carry: 0, // 適正速度を求められていた時間
        green: 0, // そのうち適正速度だった時間
        wobble: 0,
        slow: 0,
        grace: c.slowGrace + c.handleTime,
        nearMiss: false, // 重大ヒヤリがあったか
        lift: 0
      };
      this.coils.push({ id: -1, slot: co.slot, weight: 0, refill: 2.2, angle: 0 });
      this.target = this.pickDock();
      return true;
    }
    return false;
  };

  // 次の指定の出荷口（高得点の出荷口は指定しない。続けて同じところにはしない）
  ForkliftMode.prototype.pickDock = function () {
    var list = [];
    for (var i = 0; i < this.config.docks.length; i++) {
      if (i !== this.layout().special) list.push(i);
    }
    var k = list[Math.floor(this.game.rng() * list.length)];
    if (k === this.lastDock && list.length > 1) k = list[(list.indexOf(k) + 1) % list.length];
    this.lastDock = k;
    return k;
  };

  // フォークの先が入っている出荷口（指定の出荷口か、高得点の出荷口）。無ければ -1
  ForkliftMode.prototype.dockAtNose = function (L) {
    var nose = this.nosePoint(L);
    var pad = 6 * L.s;
    var candidates = [this.target, L.special];
    for (var i = 0; i < candidates.length; i++) {
      var d = L.docks[candidates[i]];
      if (!d) continue;
      if (nose.x >= d.x - pad && nose.x <= d.x + d.w + pad && nose.y >= d.y - pad && nose.y <= d.y + d.h + pad) {
        return candidates[i];
      }
    }
    return -1;
  };

  ForkliftMode.prototype.inHazard = function (L) {
    var z = L.hazard;
    var t = this.truck;
    return !!z && t.x >= z.x && t.x <= z.x + z.w && t.y >= z.y && t.y <= z.y + z.h;
  };

  ForkliftMode.prototype.tryUnload = function (L) {
    var c = this.config;
    var t = this.truck;
    var index = this.dockAtNose(L);
    if (index < 0) return false;
    var dock = L.docks[index];
    var nose = this.nosePoint(L);
    // 出荷口の奥まで速いまま入ったら「ガツン」。手前で減速が間に合えば、そのまま置ける
    var deep = Math.abs(nose.x - dock.cx) < dock.w * 0.25 && Math.abs(nose.y - dock.cy) < dock.h * 0.35;
    if (t.v > c.dockSpeed * L.s) {
      if (!deep) return false;
      this.addPopup(dock.cx, dock.y - 14, 'ゆっくり!', [255, 255, 255], 0.8);
      this.bump(L, t.v);
      t.x -= Math.cos(t.heading) * 8 * L.s;
      t.y -= Math.sin(t.heading) * 8 * L.s;
      return false;
    }
    t.state = 'unload';
    t.timer = c.handleTime;
    t.v = 0;
    this.unloadAt = index;
    return true;
  };

  ForkliftMode.prototype.finishHandling = function (L) {
    var t = this.truck;
    var c = this.config;
    var state = t.state;
    t.state = 'drive';
    t.timer = 0;
    if (state !== 'unload' || !this.load) return;
    var load = this.load;
    var ratio = load.carry > 0 ? U.clamp(load.green / load.carry, 0, 1) : 1;
    // 重大ヒヤリがあった荷は、適正ボーナスなし
    var bonus = load.nearMiss ? 0 : Math.round(ratio * c.score.green);
    var index = this.unloadAt >= 0 ? this.unloadAt : this.target;
    var special = index === L.special;
    var gain = Math.round((c.score.delivery + bonus) * (special ? c.specialMultiplier : 1));
    this.score += gain;
    this.delivered += 1;
    if (special) this.specialDelivered += 1;
    var dock = L.docks[index];
    this.addPopup(dock.cx, dock.y + dock.h + 16, '+' + gain + (special ? ' 高得点' : ' 出荷'), special ? c.colors.special : [255, 255, 255], 1.4);
    if (load.nearMiss) this.addPopup(dock.cx, dock.y + dock.h + 38, 'ヒヤリあり ボーナスなし', c.accidents.nearMiss.rgb, 1.4);
    else this.addPopup(dock.cx, dock.y + dock.h + 38, '適正 ' + Math.round(ratio * 100) + '%', c.colors.green, 1.4);
    this.game.spawnExplosion(dock.cx, dock.cy, 24, [c.colors.dock, [255, 255, 255], c.colors.green], 0.6);
    this.lastDelivery = { ratio: ratio, gain: gain, weight: load.weight, nearMiss: !!load.nearMiss, special: special };
    this.unloadAt = -1;
    this.load = null;
    this.target = -1;
  };

  // ---------------------------------------------------------------------
  // 速さのメーター
  // ---------------------------------------------------------------------
  // 置き場の前・出荷口の前は、ゆっくりでよい
  ForkliftMode.prototype.inSlowZone = function (L) {
    var t = this.truck;
    var load = this.load;
    if (load) {
      var sp = L.slots[load.slot];
      if (Math.hypot(t.x - sp.x, t.y - sp.y) < L.zone) return true;
    }
    // 狭所エリアの中は、ぶつからないようにゆっくりでよい
    if (this.inHazard(L)) return true;
    if (this.target >= 0) {
      var d = L.docks[this.target];
      var nose = this.nosePoint(L);
      if (Math.hypot(nose.x - d.cx, nose.y - d.cy) < L.zone + d.w / 2) return true;
    }
    return false;
  };

  // 今の速さが適正より遅い(-1)・適正(0)・速い(1)
  ForkliftMode.prototype.speedZone = function () {
    if (!this.load) return 0;
    var v = this.truck.v;
    if (v > this.load.band.max) return 1;
    if (v < this.load.band.min) return -1;
    return 0;
  };

  ForkliftMode.prototype.updateMeters = function (h, L) {
    var c = this.config;
    var load = this.load;
    var v = this.truck.v;
    var band = load.band;
    var zone = this.inSlowZone(L);
    load.grace = Math.max(0, load.grace - h);

    if (v > band.max) {
      load.wobble += ((c.wobbleRate * (v - band.max)) / band.max) * h;
    } else {
      load.wobble = Math.max(0, load.wobble - c.wobbleDecay * h);
    }
    if (!zone && load.grace <= 0 && v < band.min) {
      load.slow += c.slowRate * h;
    } else {
      load.slow = Math.max(0, load.slow - c.slowDecay * h);
    }
    if (!zone) {
      load.carry += h;
      if (v >= band.min && v <= band.max) load.green += h;
    }
    if (load.wobble >= 1) {
      this.miss('drop', L, '荷崩れでコイル落下');
      return;
    }
    // 落ちる寸前まで行った（1つの荷につき1回だけ数える）
    if (!load.nearMiss && load.wobble >= c.nearMissWobble) {
      load.nearMiss = true;
      this.report('nearMiss', '荷崩れ寸前', L);
    }
    if (load.slow >= 1) this.miss('late', L);
  };

  // ミス。drop: コイルが落ちた（運搬事故） / late: 納期遅れ
  ForkliftMode.prototype.miss = function (kind, L, detail) {
    var g = this.game;
    var c = this.config;
    var nose = this.nosePoint(L);
    this.misses[kind] += 1;
    this.lives = Math.max(0, this.lives - 1);
    this.flashMiss = 1;
    this.lastMiss = { kind: kind, x: nose.x, y: nose.y, time: this.time };
    if (kind === 'drop') {
      this.report('accident', detail || 'コイル落下', L);
      this.addPopup(nose.x, nose.y - 30, '荷崩れ!', c.colors.fast, 1.2);
      g.spawnExplosion(nose.x, nose.y, 40, [[90, 170, 255], [255, 255, 255], c.colors.fast], 1);
      g.shake = Math.max(g.shake, 0.3);
    } else {
      this.addPopup(nose.x, nose.y - 30, '納期遅れ', c.colors.slow, 1.2);
      this.banner = { kind: 'late', label: '納期遅れ', detail: '遅すぎて間に合わない', penalty: 0, rgb: c.colors.slow, life: 1.8, maxLife: 1.8 };
      g.spawnExplosion(nose.x, nose.y, 18, [c.colors.slow, [255, 255, 255], [90, 170, 255]], 0.5);
    }
    g.flash = Math.max(g.flash, 0.4);
    this.load = null;
    this.target = -1;
    this.truck.v = 0;
    if (this.lives <= 0) g.triggerGameOver(null, nose.x, nose.y);
  };

  // 置き場の補充
  ForkliftMode.prototype.refill = function (h) {
    for (var i = 0; i < this.coils.length; i++) {
      var co = this.coils[i];
      if (co.refill <= 0) continue;
      co.refill -= h;
      if (co.refill <= 0) this.coils[i] = this.newCoil(co.slot);
    }
  };

  // ---------------------------------------------------------------------
  // 表示用
  // ---------------------------------------------------------------------
  ForkliftMode.prototype.addPopup = function (x, y, text, rgb, life) {
    this.popups.push({ x: x, y: y, text: text, rgb: rgb, life: life, maxLife: life });
    if (this.popups.length > 30) this.popups.shift();
  };

  ForkliftMode.prototype.updatePopups = function (h) {
    var write = 0;
    for (var i = 0; i < this.popups.length; i++) {
      var pp = this.popups[i];
      pp.life -= h;
      pp.y -= 26 * h;
      if (pp.life > 0) this.popups[write++] = pp;
    }
    this.popups.length = write;
  };

  DC.ForkliftMode = ForkliftMode;
})(typeof window !== 'undefined' ? window : globalThis);
