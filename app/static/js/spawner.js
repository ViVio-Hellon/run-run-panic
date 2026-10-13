/*
 * DODGE CHAOS - コイルの出現処理
 * 画面の上下左右の外側にコイルを生成し、プレイヤーの方向を目安に進ませる。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;

  var EDGE_TOP = 0;
  var EDGE_RIGHT = 1;
  var EDGE_BOTTOM = 2;
  var EDGE_LEFT = 3;
  var EDGE_NAMES = ['top', 'right', 'bottom', 'left'];

  function Spawner(rng, config) {
    this.rng = rng || Math.random;
    this.config = config || DC.CONFIG;
    this.reset();
  }

  Spawner.prototype.reset = function () {
    this.lastEdge = -1;
    this.edgeStreak = 0;
  };

  // 同じ辺から3回以上続けて出ないようにして、四方からまんべんなく出現させる
  Spawner.prototype.pickEdge = function () {
    var edge = U.randInt(this.rng, 0, 3);
    if (edge === this.lastEdge && this.edgeStreak >= 2) {
      edge = (edge + U.randInt(this.rng, 1, 3)) % 4;
    }
    return edge;
  };

  Spawner.prototype.commitEdge = function (edge) {
    if (edge === this.lastEdge) {
      this.edgeStreak++;
    } else {
      this.lastEdge = edge;
      this.edgeStreak = 1;
    }
  };

  // 胴体（右上へ伸びる部分）まで含めて完全に画面外となる出現位置
  Spawner.prototype.edgePosition = function (edge, r, width, height) {
    var c = this.config.coil;
    var dx = r * c.depthX;
    var dy = r * c.depthY;
    var pad = c.spawnPadding;
    var rng = this.rng;
    switch (edge) {
      case EDGE_TOP:
        return { x: U.randRange(rng, 0, width), y: -(r + Math.max(0, dy)) - pad };
      case EDGE_BOTTOM:
        return { x: U.randRange(rng, 0, width), y: height + r - Math.min(0, dy) + pad };
      case EDGE_LEFT:
        return { x: -(r + Math.max(0, dx)) - pad, y: U.randRange(rng, 0, height) };
      case EDGE_RIGHT:
      default:
        return { x: width + r - Math.min(0, dx) + pad, y: U.randRange(rng, 0, height) };
    }
  };

  Spawner.prototype.isClear = function (x, y, r, coils) {
    var sep = this.config.coil.minSpawnSeparation;
    for (var i = 0; i < coils.length; i++) {
      var o = coils[i];
      var min = r + o.r + sep;
      var ddx = o.x - x;
      var ddy = o.y - y;
      if (ddx * ddx + ddy * ddy < min * min) return false;
    }
    return true;
  };

  /*
   * コイルを1つ生成する。安全な出現位置が見つからなければ null。
   * params: { width, height, player:{x,y}, coils, speedMultiplier, sizeScale, baseSpeed }
   */
  Spawner.prototype.createCoil = function (params) {
    var c = this.config.coil;
    var rng = this.rng;
    var player = params.player;
    var sizeScale = params.sizeScale || 1;
    var safeDist = c.safeSpawnDistance * sizeScale;

    for (var attempt = 0; attempt < c.spawnAttempts; attempt++) {
      var sizeIndex = U.pickWeighted(rng, c.sizeWeights);
      var r = Math.max(8, Math.round(c.sizes[sizeIndex] * sizeScale));
      var edge = this.pickEdge();
      var pos = this.edgePosition(edge, r, params.width, params.height);

      var toX = player.x - pos.x;
      var toY = player.y - pos.y;
      var dist = Math.sqrt(toX * toX + toY * toY);
      if (dist < safeDist + r) continue; // プレイヤーの目の前には出さない
      if (!this.isClear(pos.x, pos.y, r, params.coils)) continue; // 重なり防止

      var sizeT = sizeIndex / (c.sizes.length - 1);
      var speed =
        params.baseSpeed *
        params.speedMultiplier *
        (1 - c.bigCoilSlowdown * (sizeT - 0.5)) *
        U.randRange(rng, 1 - c.speedJitter, 1 + c.speedJitter);
      var angle = Math.atan2(toY, toX) + U.randRange(rng, -c.aimJitter, c.aimJitter);
      var spinDir = rng() < 0.5 ? -1 : 1;

      this.commitEdge(edge);
      return {
        id: 0,
        x: pos.x,
        y: pos.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        speed: speed,
        r: r,
        edge: EDGE_NAMES[edge],
        palette: U.randInt(rng, 0, c.palettes.length - 1),
        angle: rng() * Math.PI * 2,
        spin: spinDir * U.randRange(rng, c.spinMin, c.spinMax),
        age: 0,
        targetX: player.x,
        targetY: player.y
      };
    }
    return null;
  };

  DC.Spawner = Spawner;
  DC.EDGE_NAMES = EDGE_NAMES;
})(typeof window !== 'undefined' ? window : globalThis);
