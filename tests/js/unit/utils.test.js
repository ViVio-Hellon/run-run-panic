'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos } = require('./helpers/load');

const DC = loadDodgeChaos();
const U = DC.utils;

test('clamp は範囲内に収める', () => {
  assert.equal(U.clamp(5, 0, 10), 5);
  assert.equal(U.clamp(-3, 0, 10), 0);
  assert.equal(U.clamp(42, 0, 10), 10);
  // 画面が極端に小さく min > max になっても中央値を返して破綻しない
  assert.equal(U.clamp(3, 10, 4), 7);
});

test('distSqPointSegment は線分までの距離の2乗を返す', () => {
  assert.equal(U.distSqPointSegment(5, 3, 0, 0, 10, 0), 9); // 垂線
  assert.equal(U.distSqPointSegment(-3, 4, 0, 0, 10, 0), 25); // 端点側
  assert.equal(U.distSqPointSegment(13, 4, 0, 0, 10, 0), 25);
  assert.equal(U.distSqPointSegment(3, 4, 0, 0, 0, 0), 25); // 長さ0の線分
});

test('createRng は同じシードで同じ列を返し、0以上1未満', () => {
  const a = U.createRng(123);
  const b = U.createRng(123);
  for (let i = 0; i < 1000; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
});

test('pickWeighted は重みにおおよそ比例して選ぶ', () => {
  const rng = U.createRng(7);
  const counts = [0, 0, 0];
  for (let i = 0; i < 30000; i++) counts[U.pickWeighted(rng, [1, 2, 3])]++;
  assert.ok(Math.abs(counts[0] / 30000 - 1 / 6) < 0.02);
  assert.ok(Math.abs(counts[1] / 30000 - 2 / 6) < 0.02);
  assert.ok(Math.abs(counts[2] / 30000 - 3 / 6) < 0.02);
});
