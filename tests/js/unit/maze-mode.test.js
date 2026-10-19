'use strict';

// 電流イライラ棒（SHOCK MAZE モード）のロジック
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createMemoryStorage, run } = require('./helpers/load');

const DC = loadDodgeChaos();
const MAZE = DC.CONFIG.maze;
const SIZES = [
  [1280, 720],
  [1920, 1080],
  [1366, 768],
  [1024, 600],
  [800, 500],
  [480, 640],
  [390, 844]
];

function startMaze(options) {
  const ctx = createGame(DC, options);
  ctx.game.setPointer(640, 360);
  ctx.game.startGame('maze');
  return ctx;
}

// コイルを出さない（通路の判定だけを確かめるとき）
function noCoils(game) {
  game.maze.updateCoilSpawn = () => {};
}

// 通電する場所にカーソルを置いて、通電するまで待つ
function arm(game) {
  const t = game.maze.target();
  game.setPointer(t.x, t.y);
  for (let i = 0; i < 120 && !game.maze.armed; i++) game.update(1 / 60);
  assert.ok(game.maze.armed, '通電しない');
}

// 中心線に沿って、長さ sTo までカーソルを動かす
function walk(game, sTo, speed) {
  const L = game.maze.layout();
  const step = (speed || 240) / 60;
  let s = Math.max(0, game.maze.progress - 2);
  while (s < sTo && game.state === 'playing') {
    s = Math.min(sTo, s + step);
    const p = DC.MazeMode.pointAt(L, s);
    game.setPointer(p.x, p.y);
    game.update(1 / 60);
  }
  for (let i = 0; i < 20 && game.state === 'playing'; i++) game.update(1 / 60);
}

// ---------------------------------------------------------------------
// コースの形
// ---------------------------------------------------------------------

test('どの画面の大きさでも、通路は画面に収まり、通路どうしはくっつかない', () => {
  for (const [w, h] of SIZES) {
    MAZE.courses.forEach((course) => {
      const L = DC.MazeMode.buildLayout(course, w, h, MAZE);
      const where = `${course.name} ${w}x${h}`;
      for (const p of L.points) {
        assert.ok(p.x - L.half >= 0 && p.x + L.half <= w, `${where}: 横にはみ出す`);
        assert.ok(p.y - L.half >= MAZE.marginTop - 1 && p.y + L.half <= h, `${where}: 縦にはみ出す（HUD に重なる）`);
      }
      // 隣り合う通路の間に、通路の幅の半分以上の壁が残る
      assert.ok(L.gap - L.width >= L.width * 0.5, `${where}: 壁が薄い gap=${L.gap} width=${L.width}`);
      // 壁に触れずにいられる幅が残る
      assert.ok(L.half - DC.CONFIG.player.hitRadius >= 6.9, `${where}: 通路が狭すぎる`);
      // チェックポイントは START から GOAL の間に順に並ぶ
      const ss = L.checkpoints.map((c) => c.s);
      for (let i = 1; i < ss.length; i++) assert.ok(ss[i] > ss[i - 1]);
      assert.ok(ss[ss.length - 1] < L.total);
    });
  }
});

test('先のコースほど通路が細い', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 600]]) {
    const widths = MAZE.courses.map((c) => DC.MazeMode.buildLayout(c, w, h, MAZE).width);
    assert.ok(widths[0] > widths[1] && widths[1] > widths[2], `${w}x${h}: ${widths}`);
  }
});

test('縦長の画面では、コースを縦横入れ替えて置く', () => {
  const L = DC.MazeMode.buildLayout(MAZE.courses[0], 480, 900, MAZE);
  assert.equal(L.transposed, true);
  assert.equal(DC.MazeMode.buildLayout(MAZE.courses[0], 1280, 720, MAZE).transposed, false);
});

// ---------------------------------------------------------------------
// 通電と進み方
// ---------------------------------------------------------------------

test('START にカーソルを合わせるまでは、時間もコイルも進まない', () => {
  const { game } = startMaze({ seed: 3 });
  assert.equal(game.mode, 'maze');
  assert.equal(game.maze.armed, false);
  game.setPointer(640, 100); // START から離れたところ
  run(game, 5);
  assert.equal(game.maze.time, 0);
  assert.equal(game.coils.length, 0);
  assert.equal(game.maze.started, false);
  arm(game);
  assert.equal(game.maze.started, true);
  run(game, 1);
  assert.ok(game.maze.time > 0.9);
});

test('通路に沿って進むと、進み具合とチェックポイントが進み、GOAL で次のコースへ', () => {
  const { game } = startMaze({ seed: 4 });
  noCoils(game);
  arm(game);
  const L = game.maze.layout();
  walk(game, L.checkpoints[1].s + 5);
  assert.equal(game.maze.checkpoint, 1);
  assert.ok(game.maze.score >= 300, `得点 ${game.maze.score}`);
  walk(game, L.total);
  assert.equal(game.maze.lives, MAZE.lives, '通路の中を進んだのに ビリッ となった');
  assert.equal(game.maze.cleared, 1);
  assert.equal(game.maze.courseIndex, 1);
  assert.equal(game.maze.armed, false, '次のコースは START から通電し直す');
  assert.equal(game.maze.score, 100 * MAZE.score.percent + MAZE.score.clear);
  assert.equal(game.maze.progress, 0);
});

test('壁に触れると ビリッ。回数が減り、最後のチェックポイントからやり直す', () => {
  const { game } = startMaze({ seed: 5 });
  noCoils(game);
  arm(game);
  const L = game.maze.layout();
  walk(game, L.checkpoints[1].s + 40);
  assert.equal(game.maze.checkpoint, 1);
  const before = game.maze.progress;
  // 通路から外へ（中心線から直角に離れる）
  const p = game.player;
  const c = DC.MazeMode.closest(L, p.x, p.y);
  const a = DC.MazeMode.pointAt(L, c.s - 5);
  const b = DC.MazeMode.pointAt(L, c.s + 5);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  game.setPointer(p.x + ((a.y - b.y) / len) * L.width * 2, p.y + ((b.x - a.x) / len) * L.width * 2);
  run(game, 0.5);
  assert.equal(game.maze.lives, MAZE.lives - 1);
  assert.equal(game.maze.armed, false);
  assert.equal(game.maze.shocks, 1);
  assert.equal(game.maze.progress, before, '進み具合は失わない');
  // 触れた位置は通路の縁の上
  const hit = DC.MazeMode.closest(L, game.maze.lastShock.x, game.maze.lastShock.y);
  assert.ok(Math.abs(hit.d - L.half) < 1.5, `縁から離れている ${hit.d} / ${L.half}`);
  // その場に戻っても通電しない。チェックポイントで通電する
  const back = DC.MazeMode.pointAt(L, before);
  game.setPointer(back.x, back.y);
  run(game, 1);
  assert.equal(game.maze.armed, false);
  arm(game);
  const target = game.maze.target();
  assert.equal(target.s, L.checkpoints[1].s);
});

test('カーソルを一気に飛ばしても、壁を飛び越えて隣の通路へは抜けられない', () => {
  for (const fps of [30, 60, 144]) {
    const { game } = startMaze({ seed: 6 });
    noCoils(game);
    arm(game);
    const L = game.maze.layout();
    // START の真上（隣の通路が近い方向）の、ずっと先の通路へカーソルを飛ばす
    const far = DC.MazeMode.pointAt(L, L.total * 0.45);
    game.setPointer(far.x, far.y);
    run(game, 1.5, fps);
    assert.equal(game.maze.lives, MAZE.lives - 1, `${fps}fps: 壁を飛び越えた`);
    assert.ok(game.maze.progress < L.total * 0.1, `${fps}fps: 先へ進んだことになっている`);
  }
});

test('通電中は速く動かしすぎないように、プレイヤーの速さに上限がある', () => {
  const { game } = startMaze({ seed: 7 });
  noCoils(game);
  arm(game);
  const p = game.player;
  const x0 = p.x;
  game.maze.sweep = () => true; // 壁の判定を外して、速さだけを見る
  game.setPointer(x0 + 600, p.y);
  game.update(0.05);
  assert.ok(p.x - x0 <= MAZE.playerMaxSpeed * 0.05 + 1e-6, `動きすぎ ${p.x - x0}`);
});

// ---------------------------------------------------------------------
// 外から飛んでくるコイル
// ---------------------------------------------------------------------

test('通電中は外からコイルが飛んでくる。ときどき別々の辺から2個同時', () => {
  const { game } = startMaze({ seed: 8 });
  arm(game);
  const m = game.maze;
  // 当たらないようにして、出方だけを数える
  m.shock = () => {};
  game.findCollision = () => null;
  const edges = new Set();
  let pairs = 0;
  for (let i = 0; i < 60 * 200; i++) {
    m.time = 200; // 難しい頃の出方
    const before = game.stats.spawned;
    m.updateCoilSpawn(1 / 60);
    const added = game.coils.slice(game.coils.length - (game.stats.spawned - before));
    added.forEach((c) => edges.add(c.edge));
    if (added.length === 2) {
      pairs++;
      assert.notEqual(added[0].edge, added[1].edge);
    }
    game.updateCoils(1 / 60);
    m.difficulty = DC.utils.interpolateKeys(MAZE.keyframes, 200);
  }
  assert.deepEqual([...edges].sort(), ['bottom', 'left', 'right', 'top']);
  assert.ok(pairs >= 3, `2個同時が少ない ${pairs}`);
});

test('通電中にコイルに当たると ビリッ。通電していなければ当たらない', () => {
  const { game } = startMaze({ seed: 9 });
  noCoils(game);
  const place = () =>
    game.coils.push({ id: 900, x: game.player.x, y: game.player.y, vx: 0, vy: 0, r: 22, palette: 0, angle: 0, spin: 0, age: 0, speed: 0 });
  // 通電前
  game.setPointer(640, 100);
  run(game, 0.5);
  place();
  game.update(1 / 60);
  assert.equal(game.maze.lives, MAZE.lives);
  game.coils.length = 0;
  // 通電中
  arm(game);
  place();
  game.update(1 / 60);
  assert.equal(game.maze.lives, MAZE.lives - 1);
  assert.equal(game.maze.lastShock.coil, 900);
  assert.equal(game.coils.length, 0, 'やり直しの前に飛んでいるコイルを片付ける');
});

test('先のコースほど、コイルが多く速く飛んでくる', () => {
  const { game } = startMaze({ seed: 10 });
  const m = game.maze;
  const p1 = m.coilParams();
  m.courseIndex = 2;
  const p3 = m.coilParams();
  assert.ok(p3.interval < p1.interval);
  assert.ok(p3.speed > p1.speed);
});

// ---------------------------------------------------------------------
// 終わり方と記録
// ---------------------------------------------------------------------

test('ビリッが3回で GAME OVER。記録はイライラ棒の自己ベストに入る', () => {
  const storage = createMemoryStorage();
  const { game, store, lineStore } = startMaze({ seed: 11, storage });
  noCoils(game);
  const L = game.maze.layout();
  for (let k = 0; k < MAZE.lives; k++) {
    arm(game);
    walk(game, Math.min(L.total * 0.2, game.maze.progress + 60));
    game.maze.shock(game.player.x, game.player.y, null);
    run(game, 0.1);
  }
  assert.equal(game.state, 'dying');
  run(game, 1.5);
  assert.equal(game.state, 'gameover');
  const r = game.lastResult;
  assert.equal(r.mode, 'maze');
  assert.equal(r.reason, 'over');
  assert.ok(r.score > 0);
  assert.equal(game.mazeStore.best, r.score);
  assert.equal(store.best, 0);
  assert.equal(lineStore.best, 0);
});

test('3コースすべて抜けると ALL CLEAR。残り時間と残りの回数がボーナスになる', () => {
  const { game } = startMaze({ seed: 12 });
  noCoils(game);
  for (let k = 0; k < MAZE.courses.length; k++) {
    arm(game);
    walk(game, game.maze.layout().total, 420);
  }
  assert.equal(game.state, 'gameover');
  const r = game.lastResult;
  assert.equal(r.reason, 'clear');
  assert.equal(r.cleared, 3);
  assert.equal(r.courses, 3);
  const perCourse = 100 * MAZE.score.percent + MAZE.score.clear;
  const bonus = Math.ceil(game.maze.remaining()) * MAZE.score.timeBonus + MAZE.lives * MAZE.score.lifeBonus;
  assert.equal(r.score, perCourse * 3 + bonus);
  assert.ok(r.isNewBest);
});

test('制限時間が来たら TIME UP。制限時間は梱包ラインと共通の設定', () => {
  const { game } = startMaze({ seed: 13 });
  noCoils(game);
  game.state = 'gameover'; // 制限時間はタイトル画面で選ぶ
  game.lockTimer = 0;
  game.setLineTimeLimit(1);
  assert.equal(game.maze.timeLimit, 60);
  assert.equal(game.line.timeLimit, 60);
  game.startGame('maze');
  arm(game);
  run(game, 61);
  assert.equal(game.state, 'gameover');
  assert.equal(game.lastResult.reason, 'timeup');
  assert.equal(game.lastResult.timeLimit, 1);
  assert.equal(DC.MazeMode.bestKey(MAZE, 1), 'dodge-chaos.maze-best.v1.1m');
});

test('RETRY ではコース1から、回数も時間も元どおりで始まる', () => {
  const { game } = startMaze({ seed: 14 });
  noCoils(game);
  arm(game);
  walk(game, game.maze.layout().total);
  game.maze.shock(game.player.x, game.player.y, null);
  game.finishRun();
  run(game, 1);
  assert.ok(game.startGame());
  assert.equal(game.mode, 'maze');
  assert.equal(game.maze.courseIndex, 0);
  assert.equal(game.maze.cleared, 0);
  assert.equal(game.maze.lives, MAZE.lives);
  assert.equal(game.maze.time, 0);
  assert.equal(game.maze.score, 0);
  assert.equal(game.maze.armed, false);
});

test('一時停止の間は時間が進まない', () => {
  const { game } = startMaze({ seed: 15 });
  noCoils(game);
  arm(game);
  run(game, 1);
  const t = game.maze.time;
  assert.ok(game.pause());
  run(game, 3);
  assert.equal(game.maze.time, t);
  assert.ok(game.resume());
});
