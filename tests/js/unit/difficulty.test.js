'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos } = require('./helpers/load');

const DC = loadDodgeChaos();
const at = (t) => DC.getDifficulty(t);

test('生存時間でフェーズが切り替わる（0-15 / 15-30 / 30-60 / 60-）', () => {
  assert.equal(at(0).phase, 1);
  assert.equal(at(14.9).phase, 1);
  assert.equal(at(15).phase, 2);
  assert.equal(at(29.9).phase, 2);
  assert.equal(at(30).phase, 3);
  assert.equal(at(59.9).phase, 3);
  assert.equal(at(60).phase, 4);
  assert.equal(at(1000).phase, 4);
});

test('0〜15秒は出現少なめ、15〜30秒は頻度だけ少し上がる', () => {
  assert.ok(at(0).spawnInterval >= 1.0);
  assert.equal(at(0).speedMultiplier, 1);
  assert.equal(at(14).speedMultiplier, 1);
  assert.ok(at(29).spawnInterval < at(15).spawnInterval);
  assert.equal(at(29).speedMultiplier, 1);
});

test('30〜60秒で出現頻度と速度が上がり、60秒以降も徐々に難しくなる', () => {
  assert.ok(at(59).spawnInterval < at(30).spawnInterval);
  assert.ok(at(59).speedMultiplier > at(30).speedMultiplier);
  assert.ok(at(120).spawnInterval < at(60).spawnInterval);
  assert.ok(at(120).speedMultiplier > at(60).speedMultiplier);
  assert.ok(at(120).maxCoils > at(60).maxCoils);
});

test('難易度は単調に上がり、急激に変化しない', () => {
  let prev = at(0);
  for (let t = 0.1; t <= 400; t += 0.1) {
    const cur = at(t);
    assert.ok(cur.spawnInterval <= prev.spawnInterval + 1e-12, `interval t=${t}`);
    assert.ok(cur.speedMultiplier >= prev.speedMultiplier - 1e-12, `speed t=${t}`);
    assert.ok(cur.maxCoils >= prev.maxCoils, `maxCoils t=${t}`);
    assert.ok(cur.scoreRate >= prev.scoreRate - 1e-12, `scoreRate t=${t}`);
    // 0.1秒あたりの変化量が小さい（段差がない）
    assert.ok(prev.spawnInterval - cur.spawnInterval < 0.002, `interval jump t=${t}`);
    assert.ok(cur.speedMultiplier - prev.speedMultiplier < 0.002, `speed jump t=${t}`);
    prev = cur;
  }
});

test('出現数と速度には上限がある', () => {
  const late = at(100000);
  const last = DC.CONFIG.difficulty.keyframes[DC.CONFIG.difficulty.keyframes.length - 1];
  assert.equal(late.spawnInterval, last.interval);
  assert.equal(late.speedMultiplier, last.speed);
  assert.ok(late.maxCoils <= DC.CONFIG.difficulty.absoluteMaxCoils);
  assert.ok(late.speedMultiplier <= 1.6);
  assert.equal(late.intensity, 1);
});

test('スコアは生存時間の増加関数で、加点速度の積分と一致する', () => {
  assert.equal(DC.getScoreAt(0), 0);
  assert.equal(DC.getScoreAt(-3), 0);
  // 0〜15秒は毎秒 10→12 点へ直線的に増える
  assert.ok(Math.abs(DC.getScoreAt(15) - ((10 + 12) / 2) * 15) < 1e-9);
  // 数値積分と比較
  let sum = 0;
  const h = 0.001;
  for (let t = 0; t < 300; t += h) sum += at(t + h / 2).scoreRate * h;
  assert.ok(Math.abs(DC.getScoreAt(300) - sum) < 0.05, `${DC.getScoreAt(300)} vs ${sum}`);
  let prev = 0;
  for (let t = 0.05; t < 400; t += 0.05) {
    const s = DC.getScoreAt(t);
    assert.ok(s > prev);
    prev = s;
  }
});

test('負の時間は 0 秒として扱う', () => {
  assert.equal(at(-5).spawnInterval, at(0).spawnInterval);
  assert.equal(at(-5).phase, 1);
});
