'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createMemoryStorage, run } = require('./helpers/load');

const DC = loadDodgeChaos();
const LINE = DC.CONFIG.line;

function startLine(options, minutes) {
  const ctx = createGame(DC, options);
  if (minutes) ctx.game.setLineTimeLimit(minutes);
  ctx.game.setPointer(60, 80);
  ctx.game.startGame('line');
  return ctx;
}

// ---------------------------------------------------------------------
// 2個同時の攻撃
// ---------------------------------------------------------------------

test('2個同時のときは、別々の辺から同じ瞬間に飛んでくる', () => {
  const { game } = startLine({ seed: 11 });
  game.line.difficulty.pairChance = 1;
  game.line.enemyTimer = 0;
  // 出す処理だけを直接呼び、確率を 1 に固定して確かめる
  let pairs = 0;
  for (let i = 0; i < 60 * 30 && pairs < 10; i++) {
    game.line.difficulty.pairChance = 1;
    const before = game.coils.length;
    const spawnedBefore = game.stats.spawned;
    game.line.updateEnemySpawn(1 / 60, game.line.layout());
    const added = game.stats.spawned - spawnedBefore;
    if (added === 2) {
      pairs++;
      const [a, b] = game.coils.slice(before);
      assert.notEqual(a.edge, b.edge, '同じ辺から出ている');
      assert.equal(a.pair, b.id);
      assert.equal(b.pair, a.id);
    }
    game.coils.length = 0; // 上限にかからないよう毎回空ける
  }
  assert.ok(pairs >= 5, `2個同時が少ない: ${pairs}`);
});

test('2個同時は時間とともに起きやすくなる', () => {
  const at = (t) => DC.LineMode.interpolate(LINE.keyframes, t).pairChance;
  assert.ok(at(0) > 0);
  assert.ok(at(60) > at(0));
  assert.ok(at(240) > at(60));
  assert.ok(at(1000) <= 0.65 + 1e-9);
});

test('実際のプレイでも2個同時が起き、同時に飛んでくる数の上限は守られる', () => {
  const { game } = startLine({ seed: 21 }, 5);
  game.line.checkCollisions = () => {}; // 数を数えるため、壊れないようにする
  let maxSeen = 0;
  for (let i = 0; i < 60 * 150; i++) {
    game.update(1 / 60);
    // ふつうに出るコイルの数は上限を守る（一斉攻撃の分は別。全体の上限は守る）
    const normal = game.coils.filter((c) => !c.volley).length;
    maxSeen = Math.max(maxSeen, normal);
    assert.ok(normal <= Math.round(game.line.difficulty.maxEnemies) + 1);
    assert.ok(game.coils.length <= DC.CONFIG.difficulty.absoluteMaxCoils);
  }
  assert.ok(game.line.pairs >= 5, `pairs=${game.line.pairs}`);
  assert.ok(maxSeen > 3);
});

// ---------------------------------------------------------------------
// 時間制限
// ---------------------------------------------------------------------

test('制限時間は 1〜5分から選べ、既定は 3分', () => {
  assert.deepEqual(Array.from(LINE.timeLimitOptions), [1, 2, 3, 4, 5]);
  assert.equal(LINE.timeLimitDefault, 3);
  const { game } = createGame(DC);
  assert.equal(game.line.timeLimitMinutes, 3);
  assert.equal(game.setLineTimeLimit(5), 5);
  assert.equal(game.setLineTimeLimit(9), 3, '選べない値は既定値');
  assert.equal(game.setLineTimeLimit('2'), 2);
  assert.equal(game.setLineTimeLimit(undefined), 3);
});

test('制限時間が来たら TIME UP で終わり、そこまでのスコアを記録する', () => {
  const storage = createMemoryStorage();
  const { game, ui } = startLine({ storage }, 1);
  game.line.checkCollisions = () => {};
  game.line.score = 310;
  run(game, 30);
  assert.equal(game.state, 'playing');
  assert.ok(Math.abs(game.line.remaining() - 30) < 0.1);
  run(game, 31);
  assert.equal(game.state, 'gameover');
  assert.equal(game.lastResult.reason, 'timeup');
  assert.equal(game.lastResult.timeLimit, 1);
  assert.equal(game.line.remaining(), 0);
  assert.ok(game.lastResult.score >= 310);
  assert.equal(ui.calls.find((c) => c.name === 'showGameOver').args[0].reason, 'timeup');
  // 画面の残り時間にも渡している
  const hud = ui.calls.filter((c) => c.name === 'updateLineHud');
  assert.ok(hud.some((c) => c.args[4] > 55));
});

test('一時停止中は残り時間も減らない', () => {
  const { game } = startLine({}, 2);
  game.line.checkCollisions = () => {};
  run(game, 10);
  game.pause();
  const left = game.line.remaining();
  run(game, 30);
  assert.equal(game.line.remaining(), left);
  game.resume();
  run(game, 5);
  assert.ok(Math.abs(game.line.remaining() - (left - 5)) < 0.1);
});

test('自己ベストは制限時間ごとに別々に残る', () => {
  const storage = createMemoryStorage();
  const stores = {};
  const storeFor = (m) => {
    stores[m] = stores[m] || new DC.HighScoreStore(storage, DC.LineMode.bestKey(LINE, m));
    stores[m].load();
    return stores[m];
  };
  const { game } = createGame(DC, { storage });
  game.setLineTimeLimit(1, storeFor(1));
  game.startGame('line');
  game.line.score = 500;
  game.finishRun();
  run(game, 1);
  game.goToTitle();
  game.setLineTimeLimit(5, storeFor(5));
  game.startGame('line');
  game.line.score = 200;
  game.finishRun();
  assert.equal(storage.getItem(DC.LineMode.bestKey(LINE, 1)), '500');
  assert.equal(storage.getItem(DC.LineMode.bestKey(LINE, 5)), '200');
  assert.equal(game.lastResult.isNewBest, true, '5分の記録としては新記録');
});

test('設定の読み書きは壊れたデータや保存できない環境でも止まらない', () => {
  const storage = createMemoryStorage({ k: '{"timeLimit":4}', broken: '{', num: '7' });
  assert.equal(JSON.stringify(DC.readSetting(storage, 'k', {})), JSON.stringify({ timeLimit: 4 }));
  assert.equal(JSON.stringify(DC.readSetting(storage, 'broken', { a: 1 })), JSON.stringify({ a: 1 }));
  assert.equal(JSON.stringify(DC.readSetting(storage, 'num', { a: 1 })), JSON.stringify({ a: 1 }));
  assert.equal(JSON.stringify(DC.readSetting(storage, 'none', { a: 1 })), JSON.stringify({ a: 1 }));
  assert.equal(JSON.stringify(DC.readSetting(null, 'k', { a: 1 })), JSON.stringify({ a: 1 }));
  assert.equal(DC.writeSetting(storage, 'w', { timeLimit: 2 }), true);
  assert.equal(storage.getItem('w'), '{"timeLimit":2}');
  const throwing = { getItem() { throw new Error('x'); }, setItem() { throw new Error('y'); } };
  assert.equal(JSON.stringify(DC.readSetting(throwing, 'k', { a: 1 })), JSON.stringify({ a: 1 }));
  assert.equal(DC.writeSetting(throwing, 'k', {}), false);
  assert.equal(DC.LineMode.normalizeLimit(LINE, 4), 4);
  assert.equal(DC.LineMode.normalizeLimit(LINE, 0), 3);
});
