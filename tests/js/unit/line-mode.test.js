'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createMemoryStorage, run } = require('./helpers/load');

const DC = loadDodgeChaos();
const LINE = DC.CONFIG.line;
const STAGE = DC.LineMode.STAGE;

function startLine(options) {
  const ctx = createGame(DC, options);
  const { game } = ctx;
  game.setPointer(60, 80); // 工程から離れた場所
  assert.equal(game.startGame('line'), true);
  return ctx;
}

function noEnemies(game) {
  game.line.enemyTimer = 1e9;
}

// 工程で止まるまで進める
function runUntil(game, cond, maxSec) {
  const dt = 1 / 60;
  for (let t = 0; t < (maxSec || 30); t += dt) {
    if (cond()) return true;
    game.update(dt);
  }
  return cond();
}

function clickStation(game, index) {
  const r = game.line.stationRect(index);
  return game.click(r.x + r.w / 2, r.y + r.h / 2);
}

function placeEnemy(game, x, y, r) {
  const coil = { id: 900 + game.coils.length, x, y, vx: 0, vy: 0, r: r || 20, palette: 0, angle: 0, spin: 0, age: 0, speed: 0 };
  game.coils.push(coil);
  return coil;
}

test('PACKING LINE で開始すると、ラインモードになりライフと得点が初期化される', () => {
  const { game, ui } = startLine();
  assert.equal(game.mode, 'line');
  assert.equal(game.state, 'playing');
  assert.equal(game.line.lives, LINE.lives);
  assert.equal(game.line.score, 0);
  assert.equal(ui.calls.find((c) => c.name === 'showPlaying').args[0], 'line');
  run(game, 0.2);
  assert.ok(ui.count('updateLineHud') > 0);
});

test('コイルは右から入り、緑の工程で止まって待つ（クリックしないと進まない）', () => {
  const { game } = startLine();
  noEnemies(game);
  run(game, 0.6);
  const p = game.line.products[0];
  assert.ok(p, 'コイルが入ってこない');
  assert.ok(p.u > 1, '画面の右の外から入る');
  assert.ok(runUntil(game, () => game.line.waitingAt(STAGE.WRAP)));
  assert.equal(p.u, LINE.stations[STAGE.WRAP].u);
  run(game, 5);
  assert.equal(p.stage, STAGE.WRAP);
  assert.equal(p.status, 'waiting');
});

test('4つの工程を順にクリックすると出荷され、得点が入る', () => {
  const { game } = startLine();
  noEnemies(game);
  const order = [STAGE.WRAP, STAGE.WEIGH, STAGE.CRANE];
  let product = null;
  for (const st of order) {
    assert.ok(runUntil(game, () => game.line.waitingAt(st)), `工程 ${st} で止まらない`);
    product = product || game.line.waitingAt(st);
    // ほかの工程をクリックしても進まない
    const other = order.find((o) => o !== st);
    assert.equal(clickStation(game, other), false);
    assert.equal(clickStation(game, st), true);
    assert.equal(product.status, 'working');
    if (st === STAGE.WRAP) {
      const start = product.angle;
      run(game, LINE.stations[st].workTime * 0.5);
      assert.ok(Math.abs(product.angle - start - Math.PI) < 0.2, '半分で半周');
    }
    assert.ok(runUntil(game, () => product.stage === st + 1, 5));
  }
  assert.equal(product.wrapped, true);
  assert.ok(product.weight >= LINE.weightMin && product.weight <= LINE.weightMax);
  assert.equal(product.pallet, true);
  assert.equal(product.lift, 0);
  assert.ok(runUntil(game, () => game.line.shipped === 1, 10), '出荷されない');
  assert.equal(game.line.score, LINE.score.ship);
  assert.equal(game.score, LINE.score.ship);
  // 出荷したコイルは画面の外へ出て片付けられる
  assert.ok(runUntil(game, () => !game.line.products.includes(product), 10));
});

test('クレーンはコイルを吊り上げてからパレットに下ろす', () => {
  assert.equal(DC.LineMode.craneLift(0), 0);
  assert.equal(DC.LineMode.craneLift(0.5), 1);
  assert.equal(DC.LineMode.craneLift(1), 0);
  const { game } = startLine();
  noEnemies(game);
  for (const st of [STAGE.WRAP, STAGE.WEIGH, STAGE.CRANE]) {
    runUntil(game, () => game.line.waitingAt(st));
    const p = game.line.waitingAt(st);
    clickStation(game, st);
    if (st === STAGE.CRANE) {
      run(game, LINE.stations[st].workTime * 0.45);
      assert.ok(p.lift > 0.9, '吊り上がっていない');
      const y = game.line.productPosition(p).y;
      assert.ok(y < game.line.layout().y - 10);
    }
    runUntil(game, () => p.stage === st + 1, 5);
  }
});

test('待っているコイルが無い工程をクリックしても何も起きない', () => {
  const { game } = startLine();
  noEnemies(game);
  assert.equal(clickStation(game, STAGE.WEIGH), false);
  assert.equal(game.click(5, 5), false);
  // タイトルやよけるモードではクリックは使わない
  const dodge = createGame(DC).game;
  dodge.startGame('dodge');
  assert.equal(dodge.click(100, 100), false);
});

test('止まったコイルの後ろには間隔を空けて並ぶ', () => {
  const { game } = startLine();
  noEnemies(game);
  game.line.difficulty.productInterval = 1;
  // productInterval を毎回短くする
  for (let i = 0; i < 60 * 25; i++) {
    game.line.difficulty.productInterval = 1;
    game.line.productTimer = Math.min(game.line.productTimer, 1);
    game.update(1 / 60);
  }
  const L = game.line.layout();
  const us = game.line.products.map((p) => p.u).sort((a, b) => a - b);
  assert.ok(us.length >= 3, `並んでいない: ${us.length}`);
  assert.ok(us.length <= LINE.maxProducts);
  for (let i = 1; i < us.length; i++) {
    assert.ok((us[i] - us[i - 1]) * L.width >= L.r * LINE.gapRatio - 0.01, '重なっている');
  }
});

test('プレイヤーが当たりに行くと敵のコイルを壊せる（得点）', () => {
  const { game } = startLine();
  noEnemies(game);
  run(game, 0.2);
  game.setPointer(400, 150);
  run(game, 0.5);
  placeEnemy(game, 400, 150, 22);
  game.update(1 / 60);
  assert.equal(game.coils.length, 0);
  assert.equal(game.line.destroyed, 1);
  assert.equal(game.line.score, LINE.score.destroy);
  assert.equal(game.state, 'playing', '当たってもプレイヤーはやられない');
  assert.ok(game.particles.length > 0);
});

test('敵のコイルがラインのコイルに当たると、そのコイルはだめになりライフが減る', () => {
  const { game } = startLine();
  noEnemies(game);
  assert.ok(runUntil(game, () => game.line.waitingAt(STAGE.WRAP)));
  const pos = game.line.productPosition(game.line.waitingAt(STAGE.WRAP));
  placeEnemy(game, pos.x, pos.y - 5, 20);
  game.update(1 / 60);
  assert.equal(game.line.lives, LINE.lives - 1);
  assert.equal(game.line.products.length, 0);
  assert.equal(game.coils.length, 0);
  assert.equal(game.state, 'playing');
});

test('ライフが無くなるとライン停止（ゲームオーバー）になり、ラインモードの自己ベストに記録する', () => {
  const storage = createMemoryStorage();
  const { game, store, lineStore, ui } = startLine({ storage });
  noEnemies(game);
  game.line.score = 230;
  for (let k = 0; k < LINE.lives; k++) {
    assert.ok(runUntil(game, () => game.line.products.find((p) => p.u < 1 && p.stage < STAGE.DONE)));
    const target = game.line.products.find((p) => p.u < 1);
    const pos = game.line.productPosition(target);
    placeEnemy(game, pos.x, pos.y, 20);
    game.update(1 / 60);
  }
  assert.equal(game.line.lives, 0);
  assert.equal(game.state, 'dying');
  assert.equal(game.lastResult.mode, 'line');
  assert.equal(game.lastResult.score, 230);
  assert.equal(lineStore.best, 230);
  assert.equal(store.best, 0, 'よけるモードの記録は変わらない');
  assert.equal(storage.getItem(DC.LineMode.bestKey(LINE, 3)), '230');
  run(game, 2);
  assert.equal(game.state, 'gameover');
  assert.equal(ui.calls.find((c) => c.name === 'showGameOver').args[0].mode, 'line');
});

test('RETRY は同じモードで、TITLE からは選び直せる', () => {
  const { game } = startLine();
  noEnemies(game);
  game.line.score = 50;
  game.triggerGameOver(null);
  run(game, 2);
  assert.equal(game.startGame(), true);
  assert.equal(game.mode, 'line');
  assert.equal(game.line.score, 0, 'リトライで得点が残っている');
  assert.equal(game.line.lives, LINE.lives);
  assert.equal(game.line.products.length, 0);
  game.triggerGameOver(null);
  run(game, 2);
  assert.equal(game.goToTitle(), true);
  assert.equal(game.startGame('dodge'), true);
  assert.equal(game.mode, 'dodge');
});

test('敵のコイルはラインのコイルを狙ってくる', () => {
  const { game } = startLine({ seed: 4 });
  assert.ok(runUntil(game, () => game.line.waitingAt(STAGE.WRAP)));
  game.line.enemyTimer = 0;
  game.setPointer(5, 5);
  game.update(1 / 60);
  const enemy = game.coils[game.coils.length - 1];
  assert.ok(enemy, '敵が出てこない');
  const pos = game.line.productPosition(game.line.waitingAt(STAGE.WRAP));
  assert.equal(enemy.targetX, pos.x);
  assert.equal(enemy.targetY, pos.y);
});

test('時間とともに難しくなり、上限で止まる', () => {
  const at = (t) => DC.LineMode.interpolate(LINE.keyframes, t);
  assert.ok(at(60).enemyInterval < at(0).enemyInterval);
  assert.ok(at(60).enemySpeed > at(0).enemySpeed);
  assert.ok(at(120).productInterval < at(0).productInterval);
  assert.ok(at(300).enemyInterval < at(240).enemyInterval, '4分を過ぎても激しくなる');
  assert.deepEqual(at(10000), at(300));
  assert.equal(at(10000).intensity, 1);
});

test('画面の大きさが変わっても工程とコイルの位置関係は保たれる', () => {
  const { game } = startLine();
  noEnemies(game);
  assert.ok(runUntil(game, () => game.line.waitingAt(STAGE.WRAP)));
  const p = game.line.waitingAt(STAGE.WRAP);
  game.resize(800, 500);
  assert.equal(game.line.productPosition(p).x, game.line.stationX(STAGE.WRAP));
  assert.equal(clickStation(game, STAGE.WRAP), true);
});

test('よけるモードの流れは変わらない', () => {
  const { game, ui } = createGame(DC);
  assert.equal(game.startGame(), true);
  assert.equal(game.mode, 'dodge');
  run(game, 1);
  assert.equal(ui.count('updateLineHud'), 0);
  assert.ok(ui.count('updateHud') > 0);
});
