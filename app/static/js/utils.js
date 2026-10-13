/*
 * DODGE CHAOS - 汎用ヘルパー
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});

  function clamp(value, min, max) {
    if (min > max) return (min + max) / 2; // 画面が極端に小さい場合でも破綻させない
    return value < min ? min : value > max ? max : value;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function randRange(rng, min, max) {
    return min + (max - min) * rng();
  }

  function randInt(rng, min, maxInclusive) {
    return min + Math.floor(rng() * (maxInclusive - min + 1));
  }

  // 重み付き抽選。weights の添字を返す
  function pickWeighted(rng, weights) {
    var total = 0;
    var i;
    for (i = 0; i < weights.length; i++) total += weights[i];
    var r = rng() * total;
    for (i = 0; i < weights.length; i++) {
      r -= weights[i];
      if (r < 0) return i;
    }
    return weights.length - 1;
  }

  // 点 (px,py) と線分 (ax,ay)-(bx,by) の距離の2乗
  function distSqPointSegment(px, py, ax, ay, bx, by) {
    var abx = bx - ax;
    var aby = by - ay;
    var lenSq = abx * abx + aby * aby;
    var t = 0;
    if (lenSq > 0) {
      t = ((px - ax) * abx + (py - ay) * aby) / lenSq;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
    }
    var cx = ax + abx * t - px;
    var cy = ay + aby * t - py;
    return cx * cx + cy * cy;
  }

  // 再現性のある乱数（テスト用）。mulberry32
  function createRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rgba(rgb, alpha) {
    return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + alpha + ')';
  }

  function mixRgb(a, b, t) {
    return [
      Math.round(lerp(a[0], b[0], t)),
      Math.round(lerp(a[1], b[1], t)),
      Math.round(lerp(a[2], b[2], t))
    ];
  }

  DC.utils = {
    clamp: clamp,
    lerp: lerp,
    randRange: randRange,
    randInt: randInt,
    pickWeighted: pickWeighted,
    distSqPointSegment: distSqPointSegment,
    createRng: createRng,
    rgba: rgba,
    mixRgb: mixRgb
  };
})(typeof window !== 'undefined' ? window : globalThis);
