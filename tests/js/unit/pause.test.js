'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createMemoryStorage, run } = require('./helpers/load');

const DC = loadDodgeChaos();

test('一時停止中は時間・スコア・コイルが止まり、再開すると続きから動く', () => {
  const { game, ui } = createGame(DC);
  game.startGame('dodge');
  run(game, 3);
  const coil = { id: 1, x: 100, y: 100, vx: 50, vy: 0, r: 20, palette: 0, angle: 0, spin: 1, age: 0, speed: 50 };
  game.findCollision = () => null;
  game.coils.push(coil);
  assert.equal(game.pause(), true);
  assert.equal(game.state, 'paused');
  assert.equal(ui.count('showPause'), 1);
  const t = game.time;
  const x = coil.x;
  run(game, 5);
  assert.equal(game.time, t);
  assert.equal(coil.x, x);
  assert.equal(game.resume(), true);
  assert.equal(game.state, 'playing');
  run(game, 1);
  assert.ok(game.time > t + 0.9);
  assert.ok(coil.x > x);
});

test('一時停止はプレイ中だけ。togglePause で切り替わる', () => {
  const { game } = createGame(DC);
  assert.equal(game.pause(), false, 'タイトルでは止めない');
  game.startGame('line');
  assert.equal(game.togglePause(), true);
  assert.equal(game.state, 'paused');
  assert.equal(game.click(500, 300), false, '止まっている間は工程を進めない');
  assert.equal(game.togglePause(), true);
  assert.equal(game.state, 'playing');
  assert.equal(game.resume(), false);
});

test('途中で終了すると、そこまでのスコアで結果を出して自己ベストに記録する', () => {
  const storage = createMemoryStorage();
  const { game, ui, store } = createGame(DC, { storage });
  game.findCollision = () => null;
  game.startGame('dodge');
  run(game, 4);
  game.pause();
  assert.equal(game.finishRun(), true);
  assert.equal(game.state, 'gameover');
  assert.equal(game.lastResult.reason, 'quit');
  assert.equal(game.lastResult.score, Math.floor(game.score));
  assert.ok(store.best > 0);
  assert.equal(storage.getItem(DC.CONFIG.storageKey), String(store.best));
  assert.equal(ui.calls.find((c) => c.name === 'showGameOver').args[0].reason, 'quit');
  // 結果画面からは今までどおり RETRY / TITLE
  run(game, 1);
  assert.equal(game.startGame(), true);
  assert.equal(game.mode, 'dodge');
});

test('梱包ラインも途中で終了でき、ラインモードの記録に入る', () => {
  const { game, lineStore, store } = createGame(DC);
  game.startGame('line');
  game.line.score = 70;
  assert.equal(game.finishRun(), true);
  assert.equal(lineStore.best, 70);
  assert.equal(store.best, 0);
  assert.equal(game.lastResult.mode, 'line');
});

test('ゲームオーバーの演出中・結果画面では途中終了も一時停止もできない', () => {
  const { game } = createGame(DC);
  game.startGame('dodge');
  game.triggerGameOver(null);
  assert.equal(game.finishRun(), false);
  assert.equal(game.pause(), false);
  assert.equal(game.lastResult.reason, 'over');
});
