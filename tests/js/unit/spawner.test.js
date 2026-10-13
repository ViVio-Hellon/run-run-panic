'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos } = require('./helpers/load');

const DC = loadDodgeChaos();
const C = DC.CONFIG.coil;
const W = 1280;
const H = 720;

function params(overrides) {
  return Object.assign(
    {
      width: W,
      height: H,
      player: { x: W / 2, y: H / 2 },
      coils: [],
      speedMultiplier: 1,
      sizeScale: 1,
      baseSpeed: 190
    },
    overrides
  );
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

test('コイルは上下左右の四辺から出現する', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(42));
  const counts = { top: 0, right: 0, bottom: 0, left: 0 };
  const N = 4000;
  for (let i = 0; i < N; i++) counts[spawner.createCoil(params()).edge]++;
  for (const edge of Object.keys(counts)) {
    assert.ok(counts[edge] / N > 0.18, `${edge}: ${counts[edge]}`);
  }
});

test('同じ辺から3回以上連続して出現しない', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(3));
  let prev = null;
  let streak = 0;
  for (let i = 0; i < 3000; i++) {
    const edge = spawner.createCoil(params()).edge;
    streak = edge === prev ? streak + 1 : 1;
    prev = edge;
    assert.ok(streak <= 2);
  }
});

test('出現位置は胴体まで含めて画面の外', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(5));
  for (let i = 0; i < 2000; i++) {
    const c = spawner.createCoil(params());
    const dx = c.r * C.depthX;
    const dy = c.r * C.depthY;
    const minX = Math.min(c.x - c.r, c.x + dx - c.r);
    const maxX = Math.max(c.x + c.r, c.x + dx + c.r);
    const minY = Math.min(c.y - c.r, c.y + dy - c.r);
    const maxY = Math.max(c.y + c.r, c.y + dy + c.r);
    const outside = maxX < 0 || minX > W || maxY < 0 || minY > H;
    assert.ok(outside, JSON.stringify(c));
  }
});

test('コイルはプレイヤーの方向を目安に進む（ずれは設定範囲内）', () => {
  const rng = DC.utils.createRng(9);
  const spawner = new DC.Spawner(rng);
  for (let i = 0; i < 2000; i++) {
    const player = { x: 100 + rng() * (W - 200), y: 100 + rng() * (H - 200) };
    const c = spawner.createCoil(params({ player }));
    if (!c) continue;
    const toPlayer = Math.atan2(player.y - c.y, player.x - c.x);
    const heading = Math.atan2(c.vy, c.vx);
    assert.ok(angleDiff(toPlayer, heading) <= C.aimJitter + 1e-9);
    // 内側に向かって進む（画面へ入ってくる）
    const dot = (player.x - c.x) * c.vx + (player.y - c.y) * c.vy;
    assert.ok(dot > 0);
  }
});

test('大きさと速度に個体差がある', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(11));
  const radii = new Set();
  const speeds = [];
  for (let i = 0; i < 500; i++) {
    const c = spawner.createCoil(params());
    radii.add(c.r);
    speeds.push(c.speed);
  }
  assert.ok(radii.size >= 5);
  const min = Math.min(...speeds);
  const max = Math.max(...speeds);
  assert.ok(max / min > 1.3, `min=${min} max=${max}`);
  assert.ok(max <= 190 * 1.125 * (1 + C.speedJitter) + 1e-9);
});

test('速度倍率が反映される', () => {
  const a = new DC.Spawner(DC.utils.createRng(13)).createCoil(params({ speedMultiplier: 1 }));
  const b = new DC.Spawner(DC.utils.createRng(13)).createCoil(params({ speedMultiplier: 1.5 }));
  assert.ok(Math.abs(b.speed / a.speed - 1.5) < 1e-9);
});

test('プレイヤーのすぐ近くには出現しない', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(17));
  // プレイヤーが画面の左上の角にいる場合
  const player = { x: 12, y: 12 };
  for (let i = 0; i < 2000; i++) {
    const c = spawner.createCoil(params({ player }));
    if (!c) continue;
    const d = Math.hypot(c.x - player.x, c.y - player.y);
    assert.ok(d >= C.safeSpawnDistance + c.r - 1e-9, `d=${d}`);
  }
});

test('既存のコイルと重なる位置には出現しない', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(19));
  const coils = [];
  for (let i = 0; i < 300; i++) {
    const c = spawner.createCoil(params({ coils }));
    if (!c) continue;
    for (const o of coils) {
      const d = Math.hypot(c.x - o.x, c.y - o.y);
      assert.ok(d >= c.r + o.r + C.minSpawnSeparation - 1e-9);
    }
    coils.push(c);
    if (coils.length > 30) coils.shift();
  }
});

test('安全な位置が見つからなければ null を返す（無理に出現させない）', () => {
  const spawner = new DC.Spawner(DC.utils.createRng(23));
  const blocker = { x: W / 2, y: H / 2, r: 5000 };
  assert.equal(spawner.createCoil(params({ coils: [blocker] })), null);
});
