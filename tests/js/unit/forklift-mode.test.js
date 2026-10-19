'use strict';

// フォークリフト運搬（FORKLIFT モード）のロジック
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createMemoryStorage, run } = require('./helpers/load');
const { forkRoute } = require('./helpers/forklift-route');

const DC = loadDodgeChaos();
const F = DC.CONFIG.forklift;

function startFork(options) {
  const ctx = createGame(DC, options);
  ctx.game.setPointer(200, 300);
  ctx.game.startGame('fork');
  return ctx;
}

function P(L, u, v) {
  return { x: L.floor.x + u * L.floor.w, y: L.floor.y + v * L.floor.h };
}

// 自動運転の経由地（棚・柱・狭所エリアをよける）は helpers/forklift-route.js
function route(fork, L, special) {
  return forkRoute(fork, L, F, special);
}

// until() が true になるまで（または seconds 秒）自動運転する。speedOf で運搬中の速さを変えられる。
// special: true なら狭所エリアを抜けて高得点の出荷口へ運ぶ（エリアの中はゆっくり走る）
function autoDrive(game, seconds, until, speedOf, fps, special) {
  const fork = game.fork;
  const rate = fps || 60;
  let pts = null;
  let idx = 0;
  let key = '';
  for (let f = 0; f < seconds * rate && game.state === 'playing'; f++) {
    if (until && until()) return true;
    const L = fork.layout();
    const t = fork.truck;
    const k = (fork.load ? 'L' + fork.target : 'E') + fork.delivered + ':' + fork.lives;
    if (k !== key) {
      key = k;
      pts = route(fork, L, special);
      idx = 0;
    }
    let wp = pts[idx];
    while (!wp.final && Math.hypot(wp.x - t.x, wp.y - t.y) < 40 * L.s && idx < pts.length - 1) wp = pts[++idx];
    if (wp.final) {
      game.setPointer(wp.x, wp.y);
    } else {
      let speed = fork.load ? (speedOf ? speedOf(fork.load.band) : (fork.load.band.min + fork.load.band.max) / 2) : 230 * L.s;
      if (fork.inHazard(L)) speed = (fork.load ? 70 : 110) * L.s;
      const dist = L.nose + fork.distanceFor(speed, L);
      const a = Math.atan2(wp.y - t.y, wp.x - t.x);
      game.setPointer(t.x + Math.cos(a) * dist, t.y + Math.sin(a) * dist);
    }
    game.update(1 / rate);
  }
  return until ? until() : true;
}

// まっすぐ前に、フォークの先から dist の所へカーソルを置き続ける
function holdAhead(game, dist, seconds, fps) {
  const fork = game.fork;
  const rate = fps || 60;
  for (let i = 0; i < seconds * rate && game.state === 'playing'; i++) {
    const t = fork.truck;
    const n = fork.nosePoint();
    game.setPointer(n.x + Math.cos(t.heading) * dist, n.y + Math.sin(t.heading) * dist);
    game.update(1 / rate);
  }
}

// 床の真ん中の通路で、右向きに止まっている状態にする（試験用）
function park(fork, u, v, heading) {
  const L = fork.layout();
  const p = P(L, u, v);
  Object.assign(fork.truck, { x: p.x, y: p.y, heading: heading || 0, v: 0, state: 'drive', timer: 0 });
}

function giveLoad(fork, weight) {
  const L = fork.layout();
  fork.load = { id: 99, slot: 1, weight, angle: 0, band: fork.band(weight, L), carry: 0, green: 0, wobble: 0, slow: 0, grace: 0, nearMiss: false, lift: 0 };
  fork.target = 1;
  return fork.load;
}

// ---------------------------------------------------------------------
// 床の配置
// ---------------------------------------------------------------------

test('どの画面の大きさでも、床・棚・柱・出荷口は画面に収まり、通り道が残る', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 600], [800, 500], [480, 640], [1366, 768]]) {
    const L = DC.ForkliftMode.buildLayout(F, w, h);
    const where = `${w}x${h}`;
    const f = L.floor;
    assert.ok(f.x >= 0 && f.y >= F.marginTop - 1 && f.x + f.w <= w && f.y + f.h <= h, `${where}: 床がはみ出す`);
    const inside = (r) => r.x >= f.x - 0.5 && r.y >= f.y - 0.5 && r.x + r.w <= f.x + f.w + 0.5 && r.y + r.h <= f.y + f.h + 0.5;
    L.racks.forEach((r) => assert.ok(inside(r), `${where}: 棚がはみ出す`));
    L.docks.forEach((d) => assert.ok(inside(d), `${where}: 出荷口がはみ出す`));
    // 1列目の棚の切れ目は、車体が楽に通れる幅（車体の幅の3倍以上）
    const gap = L.racks[1].y - (L.racks[0].y + L.racks[0].h);
    assert.ok(gap >= L.hitR * 2 * 3, `${where}: 切れ目が狭い ${gap}`);
    // 出荷口と棚・柱は重ならない
    for (const d of L.docks) {
      for (const r of L.racks) assert.ok(d.x > r.x + r.w, `${where}: 出荷口が棚に重なる`);
    }
  }
});

// ---------------------------------------------------------------------
// 走り方
// ---------------------------------------------------------------------

test('フォークの先からカーソルが遠いほど速い（カーソルで誘導する）', () => {
  const speeds = [80, 160, 240].map((target) => {
    const { game } = startFork({ seed: 1 });
    park(game.fork, 0.36, 0.47, 0);
    const L = game.fork.layout();
    holdAhead(game, game.fork.distanceFor(target, L), 1.2);
    return { target, v: game.fork.truck.v / L.s };
  });
  // カーソルを追いかける分だけ少し遅れる（カーソルも動き続けるため）
  for (const s of speeds) assert.ok(Math.abs(s.v - s.target) < Math.max(6, s.target * 0.05), `狙い ${s.target} に対して ${s.v.toFixed(1)}`);
  assert.ok(speeds[0].v < speeds[1].v && speeds[1].v < speeds[2].v);
});

test('フレームレートが違っても、同じ距離を走る', () => {
  const dists = [30, 60, 144].map((fps) => {
    const { game } = startFork({ seed: 2 });
    park(game.fork, 0.36, 0.47, 0);
    const x0 = game.fork.truck.x;
    holdAhead(game, game.fork.distanceFor(180, game.fork.layout()), 1.5, fps);
    return game.fork.truck.x - x0;
  });
  for (const d of dists) assert.ok(Math.abs(d - dists[1]) / dists[1] < 0.03, `距離がずれる ${dists.map((x) => x.toFixed(1))}`);
});

test('カーソルが後ろや車体の上にあるときは、前へ走り出さない', () => {
  const { game } = startFork({ seed: 3 });
  const fork = game.fork;
  park(fork, 0.36, 0.47, 0);
  const t = fork.truck;
  // 車体の上
  game.setPointer(t.x, t.y);
  run(game, 0.5);
  assert.ok(t.v < 1, `車体の上なのに走る ${t.v}`);
  // すぐ後ろ
  const x0 = t.x;
  game.setPointer(t.x - fork.layout().nose * 1.2, t.y);
  run(game, 0.3);
  assert.ok(t.x <= x0 + 2, '後ろにカーソルがあるのに前へ進んだ');
});

// ---------------------------------------------------------------------
// 荷役
// ---------------------------------------------------------------------

test('コイルにカーソルを置けば、ゆっくり近づいて差し、持ち上げる', () => {
  const { game } = startFork({ seed: 4 });
  const fork = game.fork;
  const ok = autoDrive(game, 20, () => !!fork.load && fork.truck.state === 'drive');
  assert.ok(ok, '持ち上げられない');
  assert.equal(fork.bumps, 0, 'ぶつかった');
  assert.ok(fork.target >= 0, '出荷口が決まらない');
  assert.ok(fork.load.band.min < fork.load.band.max);
  // 取った場所は少しして補充される
  run(game, 3);
  assert.equal(fork.coils.filter((c) => c.refill <= 0).length, 3);
});

test('速いままコイルに突っ込むと、差せずにぶつかる', () => {
  const { game } = startFork({ seed: 5 });
  const fork = game.fork;
  const L = fork.layout();
  const slot = L.slots[1];
  // コイルの右、フォークの先が届く手前で、左向き・速い状態にする
  Object.assign(fork.truck, { x: slot.x + L.nose + 8, y: slot.y, heading: Math.PI, v: 200 * L.s, state: 'drive' });
  game.setPointer(slot.x - 200, slot.y);
  run(game, 0.3);
  assert.equal(fork.load, null);
  assert.ok(fork.bumps >= 1);
  assert.ok(fork.popups.some((p) => p.text === 'ゆっくり!'));
});

test('重いコイルほど適正速度が遅く、出荷するたびに幅が狭まる（下限あり）', () => {
  const { game } = startFork({ seed: 6 });
  const fork = game.fork;
  const L = fork.layout();
  const light = fork.band(8, L);
  const heavy = fork.band(25, L);
  assert.ok(heavy.max < light.max && heavy.min < light.min);
  assert.ok(heavy.max - heavy.min < light.max - light.min);
  const w0 = light.max - light.min;
  fork.delivered = 5;
  const w5 = fork.band(8, L).max - fork.band(8, L).min;
  fork.delivered = 100;
  const wMax = fork.band(8, L).max - fork.band(8, L).min;
  assert.ok(w5 < w0);
  assert.ok(Math.abs(wMax - w0 * F.bandNarrowMin) < 1e-6);
});

// ---------------------------------------------------------------------
// 速すぎ・遅すぎ
// ---------------------------------------------------------------------

test('運んでいる間に速すぎると荷崩れメーターが増え、満タンでコイルが落ちる', () => {
  const { game } = startFork({ seed: 7 });
  const fork = game.fork;
  park(fork, 0.36, 0.38, 0); // 右の壁まで、棚にも柱にも当たらない通り
  const load = giveLoad(fork, 15);
  const L = fork.layout();
  holdAhead(game, fork.distanceFor(load.band.max * 1.5, L), 1.5); // 加速して適正を超える
  assert.ok(load.wobble > 0.05, `荷崩れメーターが増えない ${load.wobble}`);
  holdAhead(game, fork.distanceFor(load.band.max * 1.5, L), 4);
  assert.equal(fork.misses.drop, 1);
  assert.equal(fork.lives, F.lives - 1);
  assert.equal(fork.load, null);
});

test('運んでいる間に遅すぎると納期メーターが増え、満タンで納期遅れ', () => {
  const { game } = startFork({ seed: 8 });
  const fork = game.fork;
  park(fork, 0.36, 0.47, 0);
  const load = giveLoad(fork, 15);
  const L = fork.layout();
  holdAhead(game, fork.distanceFor(load.band.min * 0.4, L), 1);
  assert.ok(load.slow > 0.2, `納期メーターが増えない ${load.slow}`);
  holdAhead(game, fork.distanceFor(load.band.min * 0.4, L), 3);
  assert.equal(fork.misses.late, 1);
  assert.equal(fork.lives, F.lives - 1);
});

test('適正速度なら、どちらのメーターも増えない', () => {
  const { game } = startFork({ seed: 9 });
  const fork = game.fork;
  park(fork, 0.36, 0.47, 0);
  const load = giveLoad(fork, 15);
  const L = fork.layout();
  holdAhead(game, fork.distanceFor((load.band.min + load.band.max) / 2, L), 0.8); // 加速の間
  const w = load.wobble;
  holdAhead(game, fork.distanceFor((load.band.min + load.band.max) / 2, L), 0.6);
  assert.ok(load.wobble <= w + 1e-9);
  assert.equal(load.wobble, 0);
  assert.ok(load.green > 0.5);
});

test('出荷口の前では、ゆっくりでも納期メーターは増えない。持ち上げた直後も猶予がある', () => {
  const { game } = startFork({ seed: 10 });
  const fork = game.fork;
  const L = fork.layout();
  const d = L.docks[1];
  park(fork, 0.82, 0.5, 0);
  const load = giveLoad(fork, 15);
  assert.ok(fork.inSlowZone(L));
  game.setPointer(fork.truck.x, fork.truck.y); // 止まる
  run(game, 2);
  assert.equal(load.slow, 0);
  // 置き場の外の通路では、猶予が切れると増える
  park(fork, 0.5, 0.47, 0);
  game.setPointer(fork.truck.x, fork.truck.y); // 止まったまま
  load.grace = F.slowGrace;
  run(game, F.slowGrace * 0.8);
  assert.equal(load.slow, 0, '猶予の間に増えた');
  run(game, 1);
  assert.ok(load.slow > 0);
  assert.ok(d.cx > 0);
});

test('運んでいる間に棚に強くぶつかると微小災害。荷崩れメーターが増える', () => {
  const { game } = startFork({ seed: 11 });
  const fork = game.fork;
  const L = fork.layout();
  const rack = L.racks[2];
  // 真ん中の棚の左、右向きで、速めに当てる
  Object.assign(fork.truck, { x: rack.x - L.hitR - 6, y: rack.y + rack.h / 2, heading: 0, v: 150 * L.s, state: 'drive' });
  const load = giveLoad(fork, 15);
  game.setPointer(rack.x + 300, rack.y + rack.h / 2);
  run(game, 0.2);
  assert.equal(fork.accidents.minor, 1);
  assert.ok(load.wobble >= F.accidents.minor.wobble - F.wobbleDecay * 0.2 - 1e-9, `増えない ${load.wobble}`);
  assert.ok(fork.truck.x + L.hitR <= rack.x + 0.5, '棚にめり込んだ');
});

test('出荷口に入れると下ろして出荷。適正速度で走れた割合がボーナスになる', () => {
  const { game } = startFork({ seed: 12 });
  const fork = game.fork;
  const ok = autoDrive(game, 40, () => fork.delivered >= 1);
  assert.ok(ok, '出荷できない');
  assert.equal(fork.lives, F.lives);
  assert.ok(fork.lastDelivery.ratio > 0.8, `適正の割合 ${fork.lastDelivery.ratio}`);
  assert.equal(fork.score, F.score.delivery + Math.round(fork.lastDelivery.ratio * F.score.green));
  assert.equal(fork.load, null);
  assert.equal(fork.target, -1);
});

test('自動運転で3分間、ミスなく出荷を続けられる（どのフレームレートでも）', () => {
  for (const fps of [30, 60, 144]) {
    const { game } = startFork({ seed: 13 });
    autoDrive(game, 200, null, null, fps);
    run(game, 1);
    const r = game.lastResult;
    assert.equal(r.reason, 'timeup');
    assert.ok(r.delivered >= 8, `${fps}fps: 出荷が少ない ${r.delivered}`);
    assert.deepEqual({ ...game.fork.misses }, { drop: 0, late: 0 });
  }
});

test('速すぎる運転・遅すぎる運転では、ミスが重なって終わる', () => {
  const fast = startFork({ seed: 14 }).game;
  autoDrive(fast, 180, null, (b) => b.max * 1.45);
  run(fast, 2);
  assert.equal(fast.lastResult.reason, 'over');
  assert.ok(fast.fork.misses.drop >= 2);

  const slow = startFork({ seed: 15 }).game;
  autoDrive(slow, 180, null, (b) => b.min * 0.55);
  run(slow, 2);
  assert.equal(slow.lastResult.reason, 'over');
  assert.ok(slow.fork.misses.late >= 2);
});

// ---------------------------------------------------------------------
// 狭所エリアと高得点の出荷口
// ---------------------------------------------------------------------

test('狭所エリアは床に収まり、荷の山の間は車体が通れる。高得点の出荷口はエリアの奥', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 600], [800, 500], [1366, 768]]) {
    const L = DC.ForkliftMode.buildLayout(F, w, h);
    const where = `${w}x${h}`;
    const z = L.hazard;
    const sp = L.docks[L.special];
    assert.ok(sp.cx > z.x && sp.cx < z.x + z.w && sp.cy > z.y && sp.cy < z.y + z.h, `${where}: 高得点の出荷口がエリアの外`);
    // 荷の山と上下の壁・柵の間（すり抜ける道）は、車体の幅の1.4倍以上
    const [a, b, c] = L.stacks;
    const fence = L.fences[0];
    const gaps = [fence.y - (a.y + a.h), b.y - z.y, fence.y - (c.y + c.h)];
    for (const g of gaps) assert.ok(g >= L.hitR * 2 * 1.4, `${where}: すり抜ける道が狭い ${g.toFixed(1)}`);
    // 荷の山どうしの横の間（曲がる場所）は、車体の長さ以上
    assert.ok(b.x - (a.x + a.w) >= (F.bodyLength + F.forkLength) * L.s, `${where}: 曲がる場所が狭い`);
    // 柵はエリアの下を右の壁まで（下から回り込めない）
    assert.ok(fence.x + fence.w >= L.floor.x + L.floor.w - 1);
  }
});

test('指定の出荷口は高得点の出荷口にならず、続けて同じにもならない', () => {
  const { game } = startFork({ seed: 40 });
  const fork = game.fork;
  const L = fork.layout();
  let prev = -1;
  for (let i = 0; i < 50; i++) {
    const k = fork.pickDock();
    assert.notEqual(k, L.special);
    assert.notEqual(k, prev);
    prev = k;
  }
});

test('高得点の出荷口は、どのコイルでも受け付けて、得点が倍', () => {
  const { game } = startFork({ seed: 41 });
  const fork = game.fork;
  const L = fork.layout();
  const d = L.docks[L.special];
  giveLoad(fork, 15);
  assert.notEqual(fork.target, L.special);
  fork.load.carry = 10;
  fork.load.green = 10;
  // フォークの先が高得点の出荷口に入る位置で、止まっている
  Object.assign(fork.truck, { x: d.cx - L.nose, y: d.cy, heading: 0, v: 0, state: 'drive' });
  game.setPointer(d.cx, d.cy);
  run(game, 1.2);
  assert.equal(fork.delivered, 1);
  assert.equal(fork.specialDelivered, 1);
  assert.equal(fork.lastDelivery.special, true);
  assert.equal(fork.score, Math.round((F.score.delivery + F.score.green) * F.specialMultiplier));
});

test('狭所エリアの中は、ゆっくり（止まっていても）納期メーターが増えない', () => {
  const { game } = startFork({ seed: 42 });
  const fork = game.fork;
  park(fork, 0.62, 0.235, 0);
  const load = giveLoad(fork, 15);
  assert.ok(fork.inHazard(fork.layout()));
  game.setPointer(fork.truck.x, fork.truck.y);
  run(game, 4);
  assert.equal(load.slow, 0);
  assert.ok(fork.load, '納期遅れになった');
});

test('荷の山と柵にもぶつかる（めり込まない）', () => {
  const { game } = startFork({ seed: 43 });
  const fork = game.fork;
  const L = fork.layout();
  const fence = L.fences[0];
  // 柵の下から、上向きに当てる
  Object.assign(fork.truck, { x: fence.x + fence.w * 0.3, y: fence.y + fence.h + L.hitR + 2, heading: -Math.PI / 2, v: 100 * L.s, state: 'drive' });
  game.setPointer(fork.truck.x, fence.y - 200);
  run(game, 0.5);
  assert.ok(fork.truck.y - L.hitR >= fence.y + fence.h - 0.5, '柵を抜けた');
  assert.ok(fork.accidents.internal >= 1);
});

test('自動運転で狭所エリアをすり抜けて、高得点の出荷口へ出荷できる', () => {
  for (const fps of [30, 60, 144]) {
    const { game } = startFork({ seed: 44 });
    const fork = game.fork;
    const ok = autoDrive(game, 90, () => fork.specialDelivered >= 2, null, fps, true);
    assert.ok(ok, `${fps}fps: 高得点の出荷口に出せない`);
    assert.equal(fork.lives, F.lives, `${fps}fps: ミスした`);
    assert.equal(fork.accidents.accident + fork.accidents.nearMiss, 0, `${fps}fps: 重い事故 ${JSON.stringify(fork.accidents)}`);
    assert.ok(fork.score >= 2 * F.score.delivery * F.specialMultiplier, `${fps}fps: 得点 ${fork.score}`);
  }
});

// ---------------------------------------------------------------------
// 事故の区分（課内処理・微小災害・重大ヒヤリ・運搬事故）
// ---------------------------------------------------------------------

// 真ん中の棚の左に、右向き・速さ speed で置いて、棚に当てる
function hitRack(game, speed, loaded) {
  const fork = game.fork;
  const L = fork.layout();
  const rack = L.racks[2];
  // 棚にちょうど触れる位置から（最初の1刻みで、この速さのまま当たる）
  Object.assign(fork.truck, { x: rack.x - L.hitR + 0.5, y: rack.y + rack.h / 2, heading: 0, v: speed * L.s, state: 'drive' });
  const load = loaded ? giveLoad(fork, 15) : null;
  game.setPointer(rack.x + 300, rack.y + rack.h / 2);
  game.update(1 / 60);
  return load;
}

test('ぶつかった速さで区分が決まる（運搬中の激突は運搬事故、空荷なら重大ヒヤリ）', () => {
  const { game } = startFork({ seed: 30 });
  const fork = game.fork;
  const L = fork.layout();
  const at = (v, loaded) => fork.classifyImpact(v * L.s, loaded, L);
  assert.equal(at(F.bumpSpeed - 1, true), null);
  assert.equal(at(F.bumpSpeed + 10, true), 'internal');
  assert.equal(at(F.minorImpact + 10, true), 'minor');
  assert.equal(at(F.crashImpact + 10, true), 'accident');
  assert.equal(at(F.crashImpact + 10, false), 'nearMiss');
  assert.equal(at(F.minorImpact + 10, false), 'minor');
});

test('課内処理: 軽い接触は −10点。運搬中なら荷崩れメーターが少し増える', () => {
  const { game } = startFork({ seed: 31 });
  const fork = game.fork;
  fork.score = 300;
  const load = hitRack(game, 100, true);
  assert.deepEqual({ ...fork.accidents }, { internal: 1, minor: 0, nearMiss: 0, accident: 0 });
  assert.equal(fork.score, 300 - F.accidents.internal.penalty);
  assert.ok(load.wobble > 0.05 && load.wobble <= F.accidents.internal.wobble + 1e-9);
  assert.equal(fork.lives, F.lives);
  assert.equal(fork.banner.label, '課内処理');
});

test('微小災害: 強い衝突は −50点。空荷でも数える', () => {
  const { game } = startFork({ seed: 32 });
  const fork = game.fork;
  fork.score = 300;
  hitRack(game, 180, false);
  assert.equal(fork.accidents.minor, 1);
  assert.equal(fork.score, 300 - F.accidents.minor.penalty);
  assert.equal(fork.lives, F.lives);
});

test('重大ヒヤリ: 荷崩れメーターが8割を超えたら（落ちる寸前）。その荷は適正ボーナスなし', () => {
  const { game } = startFork({ seed: 33 });
  const fork = game.fork;
  fork.score = 500;
  park(fork, 0.36, 0.38, 0);
  const load = giveLoad(fork, 15);
  const L = fork.layout();
  // 速すぎる運転で、メーターが8割を超えるまで
  for (let i = 0; i < 600 && load.wobble < F.nearMissWobble; i++) holdAhead(game, fork.distanceFor(load.band.max * 1.5, L), 1 / 60);
  assert.equal(fork.accidents.nearMiss, 1);
  assert.equal(load.nearMiss, true);
  assert.equal(fork.score, 500 - F.accidents.nearMiss.penalty);
  assert.equal(fork.banner.label, '重大ヒヤリ');
  assert.ok(fork.load, 'まだ落ちていない');
  // 減速して持ち直す。もう一度8割を超えても、同じ荷では数えない
  holdAhead(game, fork.distanceFor((load.band.min + load.band.max) / 2, L), 0.5);
  load.wobble = F.nearMissWobble + 0.05;
  game.update(1 / 60);
  assert.equal(fork.accidents.nearMiss, 1);
  // 出荷しても適正ボーナスなし
  fork.truck.state = 'unload';
  fork.truck.timer = 0;
  const before = fork.score;
  game.update(1 / 60);
  assert.equal(fork.delivered, 1);
  assert.equal(fork.score - before, F.score.delivery);
  assert.equal(fork.lastDelivery.nearMiss, true);
});

test('重大ヒヤリ: 空荷で激突しても数える（ミスにはならない）', () => {
  const { game } = startFork({ seed: 34 });
  const fork = game.fork;
  hitRack(game, F.crashImpact + 40, false);
  assert.equal(fork.accidents.nearMiss, 1);
  assert.equal(fork.lives, F.lives);
});

test('運搬事故: 運搬中に激突するとコイルが落ちる。−200点でミス', () => {
  const { game } = startFork({ seed: 35 });
  const fork = game.fork;
  fork.score = 500;
  hitRack(game, F.crashImpact + 40, true);
  assert.equal(fork.accidents.accident, 1);
  assert.equal(fork.misses.drop, 1);
  assert.equal(fork.lives, F.lives - 1);
  assert.equal(fork.load, null);
  assert.equal(fork.score, 500 - F.accidents.accident.penalty);
  assert.equal(fork.banner.label, '運搬事故');
});

test('運搬事故: 荷崩れメーターが満タンになって落ちても運搬事故。減点は 0 点より下がらない', () => {
  const { game } = startFork({ seed: 36 });
  const fork = game.fork;
  park(fork, 0.36, 0.38, 0);
  giveLoad(fork, 15);
  fork.load.wobble = 0.999;
  fork.load.nearMiss = true;
  holdAhead(game, fork.distanceFor(fork.load.band.max * 1.6, fork.layout()), 2);
  assert.equal(fork.accidents.accident, 1);
  assert.equal(fork.score, 0);
});

test('速いままコイルを差そうとすると課内処理（「ゆっくり!」）', () => {
  const { game } = startFork({ seed: 37 });
  const fork = game.fork;
  const L = fork.layout();
  const slot = L.slots[1];
  Object.assign(fork.truck, { x: slot.x + L.nose + 8, y: slot.y, heading: Math.PI, v: 100 * L.s, state: 'drive' });
  game.setPointer(slot.x - 200, slot.y);
  game.update(1 / 60);
  assert.equal(fork.accidents.internal, 1);
  assert.equal(fork.load, null);
});

test('結果に事故の内訳と納期遅れの数が入る', () => {
  const { game } = startFork({ seed: 38 });
  const fork = game.fork;
  hitRack(game, 100, false);
  hitRack(game, 180, false);
  giveLoad(fork, 12);
  fork.miss('late', fork.layout());
  game.finishRun();
  assert.deepEqual({ ...game.lastResult.accidents }, { internal: 1, minor: 1, nearMiss: 0, accident: 0, late: 1 });
});

// ---------------------------------------------------------------------
// 終わり方と記録
// ---------------------------------------------------------------------

test('ミス3回で GAME OVER。記録はフォークリフトの自己ベストに入る', () => {
  const storage = createMemoryStorage();
  const { game, store, lineStore } = startFork({ seed: 16, storage });
  const fork = game.fork;
  autoDrive(game, 40, () => fork.delivered >= 1);
  for (let i = 0; i < F.lives; i++) {
    giveLoad(fork, 12);
    fork.miss('drop', fork.layout());
  }
  assert.equal(game.state, 'dying');
  run(game, 1.5);
  const r = game.lastResult;
  assert.equal(r.mode, 'fork');
  assert.equal(r.reason, 'over');
  assert.equal(r.delivered, 1);
  assert.equal(game.forkStore.best, r.score);
  assert.equal(store.best, 0);
  assert.equal(lineStore.best, 0);
});

test('制限時間は他のモードと共通。時間が来たら TIME UP', () => {
  const { game } = startFork({ seed: 17 });
  game.state = 'gameover';
  game.lockTimer = 0;
  game.setLineTimeLimit(1);
  assert.equal(game.fork.timeLimit, 60);
  game.startGame('fork');
  run(game, 61);
  assert.equal(game.state, 'gameover');
  assert.equal(game.lastResult.reason, 'timeup');
  assert.equal(game.lastResult.timeLimit, 1);
  assert.equal(DC.ForkliftMode.bestKey(F, 1), 'dodge-chaos.fork-best.v1.1m');
});

test('RETRY では最初から。置き場は満杯、回数も時間も元どおり', () => {
  const { game } = startFork({ seed: 18 });
  const fork = game.fork;
  autoDrive(game, 40, () => fork.delivered >= 1);
  giveLoad(fork, 12);
  fork.miss('late', fork.layout());
  game.finishRun();
  run(game, 1);
  assert.ok(game.startGame());
  assert.equal(game.mode, 'fork');
  assert.equal(fork.delivered, 0);
  assert.equal(fork.lives, F.lives);
  assert.equal(fork.time, 0);
  assert.equal(fork.score, 0);
  assert.equal(fork.load, null);
  assert.equal(fork.coils.filter((c) => c.refill <= 0).length, 3);
});

test('画面の大きさが変わっても、車体は床の同じ場所に残る', () => {
  const { game } = startFork({ seed: 19 });
  const fork = game.fork;
  park(fork, 0.5, 0.47, 0);
  game.resize(1920, 1080);
  const L = fork.layout();
  const u = (fork.truck.x - L.floor.x) / L.floor.w;
  const v = (fork.truck.y - L.floor.y) / L.floor.h;
  assert.ok(Math.abs(u - 0.5) < 1e-6 && Math.abs(v - 0.47) < 1e-6);
});
