'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createGame, createFrameQueue, createMemoryStorage, run } = require('./helpers/load');

const DC = loadDodgeChaos();
const CFG = DC.CONFIG;

// 指定位置にコイルを置く（当たり判定の確認用）
function placeCoil(game, x, y, r) {
  const coil = { id: 999, x, y, vx: 0, vy: 0, r: r || 20, palette: 0, angle: 0, spin: 0, age: 0, speed: 0 };
  game.coils.push(coil);
  return coil;
}

function disableSpawning(game) {
  game.spawner.createCoil = () => null;
  if (game.assault) game.assault.enabled = false; // 一斉攻撃も止める
}

function dieNow(game) {
  placeCoil(game, game.player.x, game.player.y, 20);
  game.update(1 / 60);
}

function finishGameOver(game) {
  run(game, CFG.gameOver.revealDelay + CFG.gameOver.buttonLock + 0.1);
}

test('起動直後はタイトル画面で、マウスを動かしてもゲームは始まらない', () => {
  const { game } = createGame(DC);
  assert.equal(game.state, 'title');
  game.setPointer(100, 100);
  game.setPointer(900, 500);
  run(game, 2);
  assert.equal(game.state, 'title');
  assert.equal(game.coils.length, 0);
  assert.equal(game.time, 0);
  assert.equal(game.score, 0);
});

test('GAME START でプレイ開始し、生存時間に応じてスコアが増える', () => {
  const { game, ui } = createGame(DC);
  disableSpawning(game);
  assert.equal(game.startGame(), true);
  assert.equal(game.state, 'playing');
  assert.equal(ui.count('showPlaying'), 1);

  run(game, 1);
  assert.ok(Math.abs(game.time - 1) < 1e-6);
  const s1 = game.score;
  assert.ok(s1 > 9 && s1 < 11, `score=${s1}`);
  run(game, 4);
  assert.ok(game.score > s1);

  // HUD には整数で渡す
  const hud = ui.calls.filter((c) => c.name === 'updateHud').pop();
  assert.equal(hud.args[0], Math.floor(game.score));
  assert.ok(Number.isInteger(hud.args[0]));
});

test('プレイヤーはマウス位置へ素早く滑らかに追従する', () => {
  const { game } = createGame(DC);
  disableSpawning(game);
  game.setPointer(640, 360);
  game.startGame();
  game.setPointer(240, 160);
  const startDist = Math.hypot(640 - 240, 360 - 160);
  run(game, 0.1);
  const d1 = Math.hypot(game.player.x - 240, game.player.y - 160);
  // 0.1秒で 85% 以上近づく（遅すぎない）が、瞬間移動はしない（滑らか）
  assert.ok(d1 < startDist * 0.15, `d1=${d1}`);
  assert.ok(d1 > 0.5);
  run(game, 0.4);
  assert.ok(Math.hypot(game.player.x - 240, game.player.y - 160) < 0.5);
});

test('プレイヤーは画面の四辺まで移動でき、画面外へは出ない', () => {
  const { game } = createGame(DC);
  disableSpawning(game);
  const r = game.player.radius;
  game.startGame();

  game.setPointer(0, 0);
  run(game, 1);
  assert.ok(Math.abs(game.player.x - r) < 0.01 && Math.abs(game.player.y - r) < 0.01);

  game.setPointer(game.width - 1, game.height - 1);
  run(game, 1);
  assert.ok(Math.abs(game.player.x - (game.width - r)) < 0.01);
  assert.ok(Math.abs(game.player.y - (game.height - r)) < 0.01);

  game.setPointer(-5000, 5000);
  run(game, 1);
  assert.equal(game.player.x, r);
  assert.equal(game.player.y, game.height - r);

  game.setPointer(99999, -99999);
  for (let i = 0; i < 120; i++) {
    game.update(1 / 60);
    assert.ok(game.player.x >= r && game.player.x <= game.width - r);
    assert.ok(game.player.y >= r && game.player.y <= game.height - r);
  }
});

test('コイルに接触するとゲームオーバーになり、スコア加算とコイルの動きが止まる', () => {
  const { game, ui, store } = createGame(DC);
  disableSpawning(game);
  game.startGame();
  run(game, 3);
  const moving = placeCoil(game, -500, -500, 20);
  moving.vx = 100;
  dieNow(game);

  assert.equal(game.state, 'dying');
  assert.equal(game.player.alive, false);
  const result = game.lastResult;
  assert.equal(result.score, Math.floor(game.score));
  assert.equal(store.best, result.score);
  assert.equal(result.isNewBest, true);

  const frozenScore = game.score;
  const frozenTime = game.time;
  const frozenX = moving.x;
  run(game, 3);
  assert.equal(game.score, frozenScore);
  assert.equal(game.time, frozenTime);
  assert.equal(moving.x, frozenX);
  assert.equal(game.state, 'gameover');
  assert.equal(ui.count('showGameOver'), 1);
});

test('コイルの胴体部分（奥側）に触れてもゲームオーバー、離れていれば安全', () => {
  const { game } = createGame(DC);
  disableSpawning(game);
  game.setPointer(640, 360);
  game.startGame();
  run(game, 0.5);
  const r = 30;
  // 胴体の奥側の端にプレイヤーが来る位置にコイルを置く（正面の円の判定からは外れている）
  const len = Math.hypot(CFG.coil.depthX, CFG.coil.depthY);
  const ux = CFG.coil.depthX / len;
  const uy = CFG.coil.depthY / len;
  const backX = r * CFG.coil.depthX + ux * r * 0.8;
  const backY = r * CFG.coil.depthY + uy * r * 0.8;
  const coil = placeCoil(game, 640 - backX, 360 - backY, r);
  const reachFront = r * CFG.coil.hitboxScale + CFG.player.hitRadius;
  assert.ok(Math.hypot(640 - coil.x, 360 - coil.y) > reachFront);
  game.update(1 / 60);
  assert.equal(game.state, 'dying');

  const second = createGame(DC).game;
  disableSpawning(second);
  second.setPointer(640, 360);
  second.startGame();
  run(second, 0.5);
  const reach = r * CFG.coil.hitboxScale + CFG.player.hitRadius;
  placeCoil(second, 640 - reach - r - 2, 360, r); // 正面の円の外側すぐ横
  run(second, 1);
  assert.equal(second.state, 'playing');
});

test('ゲームオーバー後はマウスだけでは再開せず、RETRY で全状態を初期化して再開する', () => {
  const { game, ui } = createGame(DC);
  game.startGame();
  run(game, 2);
  dieNow(game);
  run(game, CFG.gameOver.revealDelay + 0.01);
  assert.equal(game.state, 'gameover');

  // 結果画面の表示直後は誤操作防止のため受け付けない
  assert.equal(game.startGame(), false);
  run(game, CFG.gameOver.buttonLock + 0.05);
  assert.ok(ui.calls.some((c) => c.name === 'setResultButtonsEnabled' && c.args[0] === true));

  game.setPointer(10, 10);
  game.setPointer(800, 600);
  run(game, 1);
  assert.equal(game.state, 'gameover');

  assert.equal(game.startGame(), true);
  assert.equal(game.state, 'playing');
  assert.equal(game.time, 0);
  assert.equal(game.score, 0);
  assert.equal(game.coils.length, 0);
  assert.equal(game.particles.length, 0);
  assert.equal(game.player.alive, true);
  assert.equal(game.spawnTimer, CFG.coil.firstSpawnDelay);
  assert.equal(game.lastResult, null);
});

test('TITLE でタイトル画面へ戻る', () => {
  const { game, ui } = createGame(DC);
  game.startGame();
  dieNow(game);
  finishGameOver(game);
  assert.equal(game.goToTitle(), true);
  assert.equal(game.state, 'title');
  assert.equal(game.coils.length, 0);
  assert.equal(ui.count('showTitle'), 1);
  run(game, 2);
  assert.equal(game.state, 'title');
  assert.equal(game.coils.length, 0);
});

test('プレイ中・演出中の GAME START / TITLE は無視される（二重開始しない）', () => {
  const { game } = createGame(DC);
  game.startGame();
  run(game, 1);
  const t = game.time;
  assert.equal(game.startGame(), false);
  assert.equal(game.time, t);
  assert.equal(game.goToTitle(), false);
  dieNow(game);
  assert.equal(game.startGame(), false);
  assert.equal(game.goToTitle(), false);
});

test('自己ベストは更新時のみ保存され、低いスコアでは上書きされない', () => {
  const storage = createMemoryStorage();
  const { game, store } = createGame(DC, { storage });
  disableSpawning(game);
  game.startGame();
  run(game, 5);
  dieNow(game);
  const first = game.lastResult.score;
  assert.equal(storage.getItem(CFG.storageKey), String(first));
  finishGameOver(game);

  game.startGame();
  run(game, 1);
  dieNow(game);
  assert.equal(game.lastResult.isNewBest, false);
  assert.equal(game.lastResult.best, first);
  assert.equal(store.best, first);
  assert.equal(storage.getItem(CFG.storageKey), String(first));

  // 再読み込み相当：新しいストアで読み直しても残っている
  const reloaded = new DC.HighScoreStore(storage, CFG.storageKey);
  assert.equal(reloaded.load(), first);
});

test('アニメーションループは1本だけで、何度リトライしても増えない', () => {
  const frames = createFrameQueue();
  const { game } = createGame(DC, { frames });
  assert.equal(game.startLoop(), true);
  assert.equal(game.startLoop(), false);
  assert.equal(frames.pending.size, 1);

  let now = 0;
  const tick = (sec) => {
    const n = Math.round(sec * 60);
    for (let i = 0; i < n; i++) {
      now += 1000 / 60;
      frames.tick(now);
      assert.equal(frames.pending.size, 1);
    }
  };

  for (let round = 0; round < 8; round++) {
    game.startGame();
    game.startLoop();
    tick(0.5);
    dieNow(game);
    tick(CFG.gameOver.revealDelay + CFG.gameOver.buttonLock + 0.1);
    assert.equal(game.state, 'gameover');
  }
  assert.equal(frames.pending.size, 1);

  game.stopLoop();
  assert.equal(frames.pending.size, 0);
});

test('リトライを繰り返してもコイルの生成ペースは変わらない', () => {
  const { game } = createGame(DC, { seed: 99 });
  game.findCollision = () => null; // 生成数だけを見るため無敵にする
  const spawnedIn = (sec) => {
    const before = game.stats.spawned;
    run(game, sec);
    return game.stats.spawned - before;
  };

  const counts = [];
  for (let round = 0; round < 5; round++) {
    game.startGame();
    counts.push(spawnedIn(10));
    game.triggerGameOver(null);
    const afterDeath = game.stats.spawned;
    finishGameOver(game);
    assert.equal(game.stats.spawned, afterDeath, 'ゲームオーバー後に生成が続いている');
  }
  // 0〜10秒の生成数は毎回ほぼ同じ（出現間隔 1.0〜1.15 秒前後）
  for (const c of counts) assert.ok(c >= 6 && c <= 13, `count=${c}`);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 4, counts.join(','));
});

test('ふつうのコイルは同時に出現せず、画面外へ離れたら削除され、数は上限を超えない', () => {
  const { game } = createGame(DC, { seed: 5 });
  game.findCollision = () => null;
  game.startGame();
  const spawnTimes = [];
  let lastCount = 0;
  let maxSeen = 0;
  const dt = 1 / 60;
  for (let i = 0; i < 300 * 60; i++) {
    const volleysBefore = game.assault.launched;
    game.update(dt);
    // 一斉攻撃（まとめて出る）を除いた、ふつうの出現の間隔を見る
    const normalSpawned = game.stats.spawned - game.assault.launched;
    if (normalSpawned > lastCount) {
      spawnTimes.push(game.time);
      lastCount = normalSpawned;
    }
    assert.ok(game.assault.launched >= volleysBefore);
    maxSeen = Math.max(maxSeen, game.coils.length);
    const limit = game.getMaxCoils(game.getScreenFactors());
    const normal = game.coils.filter((c) => !c.volley).length;
    assert.ok(normal <= limit, `t=${game.time} count=${normal}`);
    assert.ok(game.coils.length <= CFG.difficulty.absoluteMaxCoils);
    for (const c of game.coils) assert.ok(!game.isOutside(c));
  }
  for (let i = 1; i < spawnTimes.length; i++) {
    assert.ok(spawnTimes[i] - spawnTimes[i - 1] >= CFG.coil.minSpawnGap - 1 / 60 - 1e-9);
  }
  assert.ok(maxSeen <= CFG.difficulty.absoluteMaxCoils);
  assert.ok(game.stats.spawned > maxSeen * 3, '削除されずに溜まり続けている');
});

test('フレームレートが違ってもゲームの進み方は同じ', () => {
  const make = () => {
    const { game } = createGame(DC);
    disableSpawning(game);
    game.setPointer(640, 360);
    game.startGame();
    game.setPointer(100, 600);
    const c = placeCoil(game, 100, 100, 20);
    c.vx = 120;
    c.vy = 80;
    c.spin = 1.5;
    game.findCollision = () => null;
    return { game, c };
  };
  const a = make();
  const b = make();
  run(a.game, 6, 30);
  run(b.game, 6, 144);
  assert.ok(Math.abs(a.game.time - b.game.time) < 1e-6);
  assert.ok(Math.abs(a.game.score - b.game.score) < 1e-6);
  assert.ok(Math.abs(a.c.x - b.c.x) < 1e-6 && Math.abs(a.c.y - b.c.y) < 1e-6);
  assert.ok(Math.abs(a.game.player.x - b.game.player.x) < 0.01);
});

test('長いフレーム落ち（タブ復帰など）でも一度に大きく進まない', () => {
  const { game } = createGame(DC);
  disableSpawning(game);
  game.startGame();
  game.update(5);
  assert.ok(game.time <= CFG.maxDeltaTime + 1e-9);
  game.update(NaN);
  game.update(-1);
  assert.ok(game.time <= CFG.maxDeltaTime + 1e-9);
});

test('ウィンドウサイズを変更してもプレイヤーは画面内に収まる', () => {
  const { game } = createGame(DC);
  disableSpawning(game);
  game.startGame();
  game.setPointer(1200, 700);
  run(game, 1);
  game.resize(600, 400);
  const r = game.player.radius;
  assert.ok(game.player.x <= 600 - r && game.player.y <= 400 - r);
  run(game, 1);
  assert.ok(game.player.x <= 600 - r && game.player.y <= 400 - r);
  game.setPointer(599, 399);
  run(game, 1);
  assert.ok(Math.abs(game.player.x - (600 - r)) < 0.01);
  assert.ok(Math.abs(game.player.y - (400 - r)) < 0.01);

  game.resize(1600, 900);
  game.setPointer(1599, 899);
  run(game, 1);
  assert.ok(Math.abs(game.player.x - (1600 - r)) < 0.01);
});

test('極端に小さい画面でも例外を出さずに動く', () => {
  const { game } = createGame(DC, { width: 120, height: 90 });
  game.startGame();
  assert.doesNotThrow(() => run(game, 10));
  game.resize(1, 1);
  assert.doesNotThrow(() => run(game, 2));
});
