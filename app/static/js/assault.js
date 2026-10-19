/*
 * DODGE CHAOS - 時間とともに激しくなる攻撃（GAME START と PACKING LINE で共用）
 *
 *   一斉攻撃 … 画面の端が赤く光って予告（warnTime 秒）した後、まとめて飛んでくる
 *     fan     扇形。1つの辺から、狙った所へ少しずつ角度をずらして何個も
 *     curtain カーテン。1つの辺から、すき間を1つだけ残して壁のように押し寄せる
 *             （すき間の場所は予告のときに見せる）
 *     cross   はさみうち。2つの辺から同時に扇形
 *   追尾     … ふつうに出るコイルの一部が、出てからしばらく狙った相手へ曲がってくる
 *
 * どれも時間とともに起きやすく・数が多く・曲がりが強くなる（設定のキーフレームの間を補間）。
 * 必ず逃げ道が残るように、扇の間隔とカーテンのすき間の幅は下限を決めてある。
 *
 * 狙う相手は hooks で決める（GAME START はプレイヤー、PACKING LINE はラインのコイル）。
 *   hooks.aim(i, n) … i 番目の狙う点 {x, y, ref}（ref は追尾の相手を後で探すための印）
 *   hooks.speed()   … コイルの基本の速さ（px/秒）
 *   hooks.sizeScale() … 画面の大きさに合わせたコイルの大きさの倍率
 * ここは描画をしない（予告の帯と追尾の印は renderer.js が描く）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var EDGES = ['top', 'right', 'bottom', 'left'];

  function Assault(game, config, hooks) {
    this.game = game;
    this.config = config;
    this.hooks = hooks;
    this.enabled = true;
    this.reset();
  }

  Assault.EDGES = EDGES;

  Assault.prototype.reset = function () {
    this.timer = this.config.start; // 次の一斉攻撃（予告の始まり）まで
    this.warning = null; // 予告中の一斉攻撃
    this.volleys = 0;
    this.launched = 0;
    this.lastEdge = -1;
    this.counts = { fan: 0, curtain: 0, cross: 0, homing: 0 };
  };

  Assault.prototype.params = function (time) {
    return U.interpolateKeys(this.config.keyframes, time);
  };

  // 辺の上の点。along は辺に沿った位置（0〜1）。胴体まで含めて画面の外になるようにする
  Assault.prototype.edgePoint = function (edge, along, r) {
    var g = this.game;
    var c = g.config.coil;
    var pad = c.spawnPadding;
    var dx = r * c.depthX;
    var dy = r * c.depthY;
    switch (edge) {
      case 0:
        return { x: along * g.width, y: -(r + Math.max(0, dy)) - pad };
      case 2:
        return { x: along * g.width, y: g.height + r - Math.min(0, dy) + pad };
      case 3:
        return { x: -(r + Math.max(0, dx)) - pad, y: along * g.height };
      default:
        return { x: g.width + r - Math.min(0, dx) + pad, y: along * g.height };
    }
  };

  Assault.prototype.edgeLength = function (edge) {
    return edge === 0 || edge === 2 ? this.game.width : this.game.height;
  };

  // ---------------------------------------------------------------------
  // 更新（プレイ中の刻みごとに呼ぶ）
  // ---------------------------------------------------------------------
  Assault.prototype.step = function (h, time) {
    if (!this.enabled) return;
    if (this.warning) {
      this.warning.left -= h;
      if (this.warning.left <= 0) this.launch(this.warning, time);
      return;
    }
    this.timer -= h;
    if (this.timer > 0) return;
    this.warning = this.plan(time);
    var p = this.params(time);
    this.timer = Math.max(this.config.minInterval, p.volleyInterval * U.randRange(this.game.rng, 0.85, 1.15));
  };

  // 次の一斉攻撃を決めて、予告を始める
  Assault.prototype.plan = function (time) {
    var g = this.game;
    var rng = g.rng;
    var p = this.params(time);
    var roll = rng();
    var type = roll < p.crossChance ? 'cross' : roll < p.crossChance + p.curtainChance ? 'curtain' : 'fan';
    var edge = this.pickEdge(-1);
    var w = { type: type, edges: [edge], left: this.config.warnTime, total: this.config.warnTime, time: time, parts: [] };
    if (type === 'cross') {
      // 向かい合う辺か、となりの辺から（同じ辺は避ける）
      var second = this.pickEdge(edge);
      w.edges.push(second);
      var half = Math.max(2, Math.round(p.fanCount * 0.7));
      w.parts.push(this.planFan(edge, half, p, 0));
      w.parts.push(this.planFan(second, half, p, 1));
    } else if (type === 'curtain') {
      w.parts.push(this.planCurtain(edge, p));
    } else {
      w.parts.push(this.planFan(edge, Math.round(p.fanCount), p, 0));
    }
    return w;
  };

  Assault.prototype.pickEdge = function (avoid) {
    var e = U.randInt(this.game.rng, 0, 3);
    if (e === avoid || e === this.lastEdge) e = (e + 1 + U.randInt(this.game.rng, 0, 1)) % 4;
    if (e === avoid) e = (e + 1) % 4;
    this.lastEdge = e;
    return e;
  };

  // 扇形: 辺の上の1か所のあたりから、狙った点へ角度をずらして n 個
  Assault.prototype.planFan = function (edge, n, p, index) {
    var cfg = this.config;
    var sizeScale = this.hooks.sizeScale();
    var r = Math.max(10, Math.round(cfg.fanRadius * sizeScale));
    var along = U.randRange(this.game.rng, 0.2, 0.8);
    var len = this.edgeLength(edge);
    var stepAlong = (r * 2.6) / len; // 出る場所も少しずつずらす（重ならないように）
    var start = along - (stepAlong * (n - 1)) / 2;
    return { kind: 'fan', edge: edge, along: along, from: start, to: start + stepAlong * (n - 1), n: n, r: r, index: index };
  };

  // カーテン: 辺に沿ってすき間なく並べ、1か所だけ gap の幅のすき間を空ける
  Assault.prototype.planCurtain = function (edge, p) {
    var cfg = this.config;
    var sizeScale = this.hooks.sizeScale();
    var r = Math.max(10, Math.round(cfg.curtainRadius * sizeScale));
    var len = this.edgeLength(edge);
    var spacing = r * 2 + cfg.curtainSpacing * sizeScale;
    var gap = Math.max(cfg.curtainGap * sizeScale, spacing * 1.5);
    var gapCenter = U.randRange(this.game.rng, 0.15, 0.85) * len;
    var slots = [];
    for (var x = spacing / 2; x < len; x += spacing) {
      if (Math.abs(x - gapCenter) < gap / 2 + r) continue;
      slots.push(x / len);
    }
    return { kind: 'curtain', edge: edge, slots: slots, gapFrom: (gapCenter - gap / 2) / len, gapTo: (gapCenter + gap / 2) / len, r: r };
  };

  // 予告が終わった。まとめて出す
  Assault.prototype.launch = function (w, time) {
    var g = this.game;
    var p = this.params(time);
    var cap = g.config.difficulty.absoluteMaxCoils;
    this.warning = null;
    this.volleys += 1;
    this.counts[w.type] += 1;
    var first = g.coils.length;
    for (var k = 0; k < w.parts.length; k++) {
      var part = w.parts[k];
      if (part.kind === 'curtain') {
        var speed = this.hooks.speed() * this.config.curtainSpeed;
        var dir = [[0, 1], [-1, 0], [0, -1], [1, 0]][part.edge];
        for (var i = 0; i < part.slots.length && g.coils.length < cap; i++) {
          var pos = this.edgePoint(part.edge, part.slots[i], part.r);
          this.add(pos, dir[0] * speed, dir[1] * speed, part.r, part.edge, null);
        }
      } else {
        var aims = part.n;
        var fanSpeed = this.hooks.speed() * this.config.fanSpeed;
        var mid = (aims - 1) / 2;
        for (var j = 0; j < aims && g.coils.length < cap; j++) {
          var t = aims > 1 ? j / (aims - 1) : 0.5;
          var from = this.edgePoint(part.edge, U.lerp(part.from, part.to, t), part.r);
          var target = this.hooks.aim(j + part.index * aims, aims * w.parts.length);
          var a = Math.atan2(target.y - from.y, target.x - from.x) + (j - mid) * this.config.fanSpread;
          this.add(from, Math.cos(a) * fanSpeed, Math.sin(a) * fanSpeed, part.r, part.edge, target.ref);
        }
      }
    }
    for (var m = first; m < g.coils.length; m++) g.coils[m].volley = w.type; // どの一斉攻撃で出たか
    return p;
  };

  Assault.prototype.add = function (pos, vx, vy, r, edge, ref) {
    var g = this.game;
    var c = g.config.coil;
    var coil = {
      id: g.nextCoilId++,
      x: pos.x,
      y: pos.y,
      vx: vx,
      vy: vy,
      speed: Math.sqrt(vx * vx + vy * vy),
      r: r,
      edge: EDGES[edge],
      palette: U.randInt(g.rng, 0, c.palettes.length - 1),
      angle: g.rng() * Math.PI * 2,
      spin: (g.rng() < 0.5 ? -1 : 1) * U.randRange(g.rng, c.spinMin, c.spinMax),
      age: 0,
      volley: true,
      ref: ref
    };
    g.coils.push(coil);
    g.stats.spawned++;
    this.launched += 1;
    return coil;
  };

  // ふつうに出たコイルを、確率で追尾にする
  Assault.prototype.maybeHoming = function (coil, time, ref) {
    if (!this.enabled || !coil || ref === null || ref === undefined) return false;
    var p = this.params(time);
    if (!(p.homingChance > 0) || this.game.rng() >= p.homingChance) return false;
    coil.homing = { until: this.config.homingTime, turn: p.homingTurn };
    coil.ref = ref;
    this.counts.homing += 1;
    return true;
  };

  /*
   * 追尾: 出てから homing.until 秒の間、狙った相手 (tx,ty) の方へ、1秒あたり最大 turn ラジアンだけ曲がる。
   * 速さは変えない。相手が見つからなければ、まっすぐ進む。
   */
  Assault.steer = function (coil, tx, ty, h) {
    var hm = coil.homing;
    if (!hm || coil.age > hm.until) return false;
    var want = Math.atan2(ty - coil.y, tx - coil.x);
    var cur = Math.atan2(coil.vy, coil.vx);
    var d = want - cur;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    var turn = U.clamp(d, -hm.turn * h, hm.turn * h);
    var speed = Math.sqrt(coil.vx * coil.vx + coil.vy * coil.vy);
    coil.vx = Math.cos(cur + turn) * speed;
    coil.vy = Math.sin(cur + turn) * speed;
    return true;
  };

  DC.Assault = Assault;
})(typeof window !== 'undefined' ? window : globalThis);
