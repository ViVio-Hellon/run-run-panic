/*
 * DODGE CHAOS - 難易度
 * 生存時間からコイルの出現間隔・速度倍率・同時出現数・加点速度を求める。
 * キーフレーム間を線形補間するので、段階的かつ滑らかに難しくなる。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});

  function getPhase(time, phaseStarts) {
    var phase = 1;
    for (var i = 1; i < phaseStarts.length; i++) {
      if (time >= phaseStarts[i]) phase = i + 1;
    }
    return phase;
  }

  function getDifficulty(time, settings) {
    var cfg = settings || DC.CONFIG.difficulty;
    var keys = cfg.keyframes;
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

    var maxCoils = Math.round(a.maxCoils + (b.maxCoils - a.maxCoils) * f);
    return {
      phase: getPhase(t, cfg.phaseStarts),
      spawnInterval: a.interval + (b.interval - a.interval) * f,
      speedMultiplier: a.speed + (b.speed - a.speed) * f,
      maxCoils: Math.min(maxCoils, cfg.absoluteMaxCoils),
      scoreRate: a.scoreRate + (b.scoreRate - a.scoreRate) * f,
      // 演出用の強度 0〜1（背景の色味に使う）
      intensity: Math.min(1, t / keys[keys.length - 1].t)
    };
  }

  // 生存時間 time までに得られるスコア（加点速度の積分）。
  // 時間だけで決まるため、フレームレートによってスコアが変わらない。
  function getScoreAt(time, settings) {
    var keys = (settings || DC.CONFIG.difficulty).keyframes;
    var t = time > 0 ? time : 0;
    var total = 0;
    for (var i = 0; i < keys.length - 1; i++) {
      var a = keys[i];
      var b = keys[i + 1];
      if (t <= a.t) return total;
      var end = Math.min(t, b.t);
      var rateEnd = a.scoreRate + ((b.scoreRate - a.scoreRate) * (end - a.t)) / (b.t - a.t);
      total += ((a.scoreRate + rateEnd) / 2) * (end - a.t);
    }
    var last = keys[keys.length - 1];
    if (t > last.t) total += last.scoreRate * (t - last.t);
    return total;
  }

  DC.getDifficulty = getDifficulty;
  DC.getScoreAt = getScoreAt;
})(typeof window !== 'undefined' ? window : globalThis);
