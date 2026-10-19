'use strict';

// 時間とともに激しくなる攻撃（一斉攻撃・追尾）— GAME START と PACKING LINE
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, run } = require('./helpers/load');

const DC = loadDodgeChaos();
const CFG = DC.CONFIG;
const AD = CFG.assault.dodge;
const AL = CFG.assault.line;

function startDodge(seed) {
  const ctx = createGame(DC, { seed });
  ctx.game.setPointer(640, 360);
  ctx.game.startGame();
  ctx.game.findCollision = () => null; // 出方だけを見るため無敵にする
  ctx.game.spawner.createCoil = () => null; // ふつうの出現は止める
  return ctx;
}

// 予告が始まるまで進める
function untilWarning(game, assault, limit) {
  for (let i = 0; i < (limit || 120) * 60; i++) {
    game.update(1 / 60);
    if (assault.warning) return assault.warning;
  }
  return null;
}

function isOutside(game, c) {
  return c.x < 0 || c.x > game.width || c.y < 0 || c.y > game.height;
}

// ---------------------------------------------------------------------
// GAME START
// ---------------------------------------------------------------------

test('一斉攻撃は始まってしばらくは来ない。来る前に予告がある', () => {
  const { game } = startDodge(1);
  run(game, AD.start - 1);
  assert.equal(game.assault.volleys, 0);
  assert.equal(game.assault.warning, null);
  const w = untilWarning(game, game.assault, 10);
  assert.ok(w, '予告が始まらない');
  assert.ok(game.time >= AD.start - 1e-6);
  // 予告の間はまだ出ない
  run(game, AD.warnTime * 0.8);
  assert.equal(game.coils.length, 0);
  assert.ok(game.assault.warning);
  run(game, AD.warnTime * 0.3);
  assert.equal(game.assault.warning, null);
  assert.ok(game.coils.length >= 3, `出ない ${game.coils.length}`);
  for (const c of game.coils) assert.ok(c.volley);
});

test('扇形: 予告した辺の画面の外から、狙った所へ一定の角度ずつずらして飛んでくる', () => {
  const { game } = startDodge(2);
  const a = game.assault;
  a.plan = function (time) {
    const p = this.params(time);
    return { type: 'fan', edges: [0], left: AD.warnTime, total: AD.warnTime, time, parts: [this.planFan(0, 5, p, 0)] };
  };
  untilWarning(game, a, 60);
  run(game, AD.warnTime + 0.02);
  const fan = game.coils.filter((c) => c.volley === 'fan');
  assert.equal(fan.length, 5);
  for (const c of fan) assert.equal(c.edge, 'top');
  // プレイヤーのいる所で、となりどうしのコイルの通り道の間に、すり抜けられるすき間がある
  // （通り道からプレイヤーまでの横のずれを並べて、差がコイルの太さ＋プレイヤーの大きさより広い）
  const px = game.player.x;
  const py = game.player.y;
  const offsets = fan
    .map((c) => {
      const len = Math.hypot(c.vx, c.vy);
      return ((px - c.x) * c.vy - (py - c.y) * c.vx) / len;
    })
    .sort((x, y) => x - y);
  const need = 2 * (fan[0].r * CFG.coil.hitboxScale + CFG.player.hitRadius);
  for (let i = 1; i < offsets.length; i++) {
    assert.ok(offsets[i] - offsets[i - 1] > need, `すき間が無い ${(offsets[i] - offsets[i - 1]).toFixed(1)} <= ${need}`);
  }
  // 真ん中はプレイヤーの方を向く
  const mid = fan[2];
  const toPlayer = Math.atan2(game.player.y - mid.y, game.player.x - mid.x);
  assert.ok(Math.abs(Math.atan2(mid.vy, mid.vx) - toPlayer) < 0.15);
});

test('カーテン: 辺に沿って並び、予告で見せたすき間だけが空いている（すき間は通れる幅）', () => {
  for (const edge of [0, 1, 2, 3]) {
    const { game } = startDodge(10 + edge);
    const a = game.assault;
    a.plan = function (time) {
      return { type: 'curtain', edges: [edge], left: AD.warnTime, total: AD.warnTime, time, parts: [this.planCurtain(edge, this.params(time))] };
    };
    const w = untilWarning(game, a, 60);
    const part = w.parts[0];
    run(game, AD.warnTime + 0.02);
    const coils = game.coils.filter((c) => c.volley === 'curtain');
    assert.ok(coils.length >= 6, `少ない ${coils.length}`);
    const horizontal = edge === 0 || edge === 2;
    const len = horizontal ? game.width : game.height;
    for (const c of coils) {
      // まっすぐ画面の内側へ
      if (horizontal) assert.ok(Math.abs(c.vx) < 1e-9 && Math.sign(c.vy) === (edge === 0 ? 1 : -1));
      else assert.ok(Math.abs(c.vy) < 1e-9 && Math.sign(c.vx) === (edge === 3 ? 1 : -1));
      assert.ok(isOutside(game, c));
    }
    // 予告のすき間の中を通るコイルは無く、すき間の幅はプレイヤーが楽に通れる
    const pos = coils.map((c) => (horizontal ? c.x : c.y)).sort((x, y) => x - y);
    const gapFrom = part.gapFrom * len;
    const gapTo = part.gapTo * len;
    for (const c of coils) {
      const at = horizontal ? c.x : c.y;
      assert.ok(at + c.r <= gapFrom + 1 || at - c.r >= gapTo - 1, `すき間の中にコイル ${at}`);
    }
    let widest = 0;
    for (let i = 1; i < pos.length; i++) widest = Math.max(widest, pos[i] - pos[i - 1] - 2 * coils[0].r);
    widest = Math.max(widest, pos[0] - coils[0].r, len - pos[pos.length - 1] - coils[0].r);
    assert.ok(widest >= AD.curtainGap * 0.8, `すき間が狭い ${widest}`);
    // すき間以外は、プレイヤーが通れないくらい詰まっている
    const sorted = pos.filter((x) => x < gapFrom || x > gapTo);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i - 1] < gapFrom && sorted[i] > gapTo) continue;
      assert.ok(sorted[i] - sorted[i - 1] - 2 * coils[0].r < CFG.player.hitRadius * 2 + 30);
    }
  }
});

test('はさみうち: 2つの別々の辺から同時に来る', () => {
  const { game } = startDodge(20);
  const a = game.assault;
  a.params = (t) => ({ ...DC.utils.interpolateKeys(AD.keyframes, t), crossChance: 1, curtainChance: 0 });
  const w = untilWarning(game, a, 60);
  assert.equal(w.type, 'cross');
  assert.notEqual(w.edges[0], w.edges[1]);
  run(game, AD.warnTime + 0.02);
  const edges = new Set(game.coils.map((c) => c.edge));
  assert.equal(edges.size, 2);
});

test('時間とともに、一斉攻撃は頻繁に・数が多く・追尾は多く強くなる', () => {
  const a = createGame(DC, { seed: 1 }).game.assault;
  const early = a.params(30);
  const late = a.params(300);
  assert.ok(late.volleyInterval < early.volleyInterval);
  assert.ok(late.fanCount > early.fanCount);
  assert.ok(late.homingChance > early.homingChance);
  assert.ok(late.homingTurn > early.homingTurn);
  assert.ok(late.crossChance > early.crossChance);
  assert.equal(a.params(0).homingChance, 0);
  // ふつうのコイルも、4分を過ぎてもまだ速く・多くなる
  assert.ok(DC.getDifficulty(330).speedMultiplier > DC.getDifficulty(240).speedMultiplier);
  assert.ok(DC.getDifficulty(330).spawnInterval < DC.getDifficulty(240).spawnInterval);
});

test('実際のプレイでも、時間がたつと一斉攻撃と追尾が増えていく', () => {
  const { game } = createGame(DC, { seed: 30 });
  game.setPointer(640, 360);
  game.startGame();
  game.findCollision = () => null;
  const at = (sec) => {
    run(game, sec - game.time);
    return { v: game.assault.volleys, h: game.assault.counts.homing };
  };
  const a = at(120);
  const b = at(240);
  assert.ok(a.v >= 4, `2分までの一斉攻撃 ${a.v}`);
  assert.ok(b.v - a.v > a.v - 0, `後半の方が多い ${a.v} → ${b.v}`);
  assert.ok(b.h - a.h > a.h, `追尾も後半の方が多い ${a.h} → ${b.h}`);
  assert.ok(game.coils.length <= CFG.difficulty.absoluteMaxCoils);
});

// ---------------------------------------------------------------------
// 追尾
// ---------------------------------------------------------------------

test('追尾: 速さは変えずに、1秒あたり決まった角度までしか曲がらず、決まった時間で終わる', () => {
  const coil = { x: 0, y: 0, vx: 200, vy: 0, age: 0, homing: { until: 1.5, turn: 1.2 } };
  const h = 1 / 120;
  let prev = 0;
  // 真下にいる相手へ曲がる
  for (let i = 0; i < 60; i++) {
    DC.Assault.steer(coil, 0, 1000, h);
    coil.age += h;
    const a = Math.atan2(coil.vy, coil.vx);
    assert.ok(a - prev <= 1.2 * h + 1e-9, '曲がりすぎ');
    prev = a;
    assert.ok(Math.abs(Math.hypot(coil.vx, coil.vy) - 200) < 1e-6);
  }
  assert.ok(prev > 0.55 && prev < 0.65, `0.5秒で約0.6rad ${prev}`);
  coil.age = 2;
  const vx = coil.vx;
  assert.equal(DC.Assault.steer(coil, 0, 1000, h), false);
  assert.equal(coil.vx, vx);
});

test('追尾するコイルはプレイヤーの方へ曲がってくる', () => {
  const { game } = startDodge(40);
  game.assault.enabled = false;
  game.setPointer(640, 600);
  run(game, 0.5);
  const coil = { id: 7777, x: -30, y: 100, vx: 220, vy: 0, r: 20, palette: 0, angle: 0, spin: 0, age: 0, speed: 220, homing: { until: 1.8, turn: 1.4 }, ref: 'player' };
  game.coils.push(coil);
  run(game, 1);
  assert.ok(coil.vy > 50, `曲がらない vy=${coil.vy}`);
});

// ---------------------------------------------------------------------
// PACKING LINE
// ---------------------------------------------------------------------

function startLine(seed) {
  const ctx = createGame(DC, { seed });
  ctx.game.setPointer(640, 650);
  ctx.game.startGame('line');
  ctx.game.line.checkCollisions = () => {};
  return ctx;
}

test('PACKING LINE でも一斉攻撃が来て、ラインのコイルを狙う', () => {
  const { game } = startLine(50);
  const line = game.line;
  run(game, AL.start - 1);
  assert.equal(line.assault.volleys, 0);
  const w = untilWarning(game, line.assault, 20);
  assert.ok(w);
  assert.notEqual(w.type, 'curtain', 'ラインではカーテンは使わない');
  const ids = new Set(line.products.map((p) => p.id));
  run(game, AL.warnTime + 0.02);
  const volley = game.coils.filter((c) => c.volley);
  assert.ok(volley.length >= 3);
  const aimed = volley.filter((c) => ids.has(c.ref));
  assert.ok(aimed.length >= volley.length - 1, '狙っていない');
});

test('PACKING LINE の追尾は、狙ったラインのコイルが動いても追いかける', () => {
  const { game } = startLine(51);
  const line = game.line;
  line.assault.enabled = false;
  run(game, 12);
  const p = line.products.find((x) => x.stage < 4);
  assert.ok(p);
  const pos = line.productPosition(p);
  const coil = { id: 8888, x: pos.x + 400, y: -40, vx: 0, vy: 200, r: 20, palette: 0, angle: 0, spin: 0, age: 0, speed: 200, homing: { until: 2.2, turn: 1.2 }, ref: p.id };
  game.coils.push(coil);
  run(game, 0.8);
  assert.ok(coil.vx < -40, `ラインのコイルの方へ曲がらない vx=${coil.vx}`);
  assert.deepEqual(line.homingPoint(coil), line.productPosition(p));
  // 狙ったコイルが無くなったら、まっすぐ進む
  line.products.length = 0;
  assert.equal(line.homingPoint(coil), null);
});

test('PACKING LINE も時間とともに一斉攻撃と追尾が増えていく', () => {
  const { game } = startLine(52);
  game.setLineTimeLimit && game.line.setTimeLimit(5);
  const line = game.line;
  run(game, 150);
  const a = { v: line.assault.volleys, h: line.assault.counts.homing };
  run(game, 145);
  const b = { v: line.assault.volleys, h: line.assault.counts.homing };
  assert.ok(a.v >= 4, `2分半までの一斉攻撃 ${a.v}`);
  assert.ok(b.v - a.v > a.v, `後半の方が多い ${a.v} → ${b.v}`);
  assert.ok(b.h - a.h > a.h, `追尾も後半の方が多い ${a.h} → ${b.h}`);
});
