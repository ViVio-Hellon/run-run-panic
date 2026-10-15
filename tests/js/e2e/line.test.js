'use strict';

/*
 * コイル梱包ライン（PACKING LINE モード）の実ブラウザーでの確認。
 *   npm run test:e2e
 * 実際のマウス操作で工程をクリックし、出荷・敵の撃退・ライン停止までを確かめる。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('Playwright が見つかりません。先に `npm install` を実行してください。');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SHOTS = path.join(ROOT, 'test-results', 'e2e');
const GAME_URL = pathToFileURL(path.join(ROOT, 'app', 'templates', 'index.html')).href;
const LINE_KEY = 'dodge-chaos.line-best.v1.3m'; // 制限時間（既定 3分）ごとの自己ベスト

let browser;

async function open(context) {
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
  });
  await page.goto(GAME_URL);
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
  return { page, problems };
}

async function startLine(page) {
  await page.mouse.move(640, 650);
  await page.click('#line-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
}

async function clickStation(page, index) {
  await page.waitForFunction((i) => !!window.DodgeChaos.game.line.waitingAt(i), index, { timeout: 20000 });
  const r = await page.evaluate((i) => window.DodgeChaos.game.line.stationRect(i), index);
  await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2, { steps: 4 });
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction((i) => !window.DodgeChaos.game.line.waitingAt(i) || window.DodgeChaos.game.line.workingAt(i), index);
}

// 試験のため、敵のコイルを指定した位置に置く
function placeEnemy(page, x, y) {
  return page.evaluate(
    ([px, py]) => {
      const g = window.DodgeChaos.game;
      g.coils.push({ id: 5000 + g.coils.length, x: px, y: py, vx: 0, vy: 0, r: 22, palette: 1, angle: 0, spin: 1, age: 0, speed: 0 });
    },
    [x, y]
  );
}

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
});

test('L1. タイトルから PACKING LINE を選ぶと、ラインと専用の表示が出る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  assert.ok(await page.isVisible('#line-button'));
  assert.equal(await page.textContent('#title-line-best'), '0');
  await startLine(page);
  assert.equal(await page.getAttribute('body', 'data-mode'), 'line');
  assert.ok(await page.isVisible('#hud-shipped'));
  assert.equal(await page.isVisible('#hud-time'), false);
  assert.equal(await page.locator('#hud-lives .hud-life:not(.hud-life--lost)').count(), 3);
  assert.ok(await page.isVisible('#line-hint'));
  assert.deepEqual(problems, []);
  await context.close();
});

test('L2. 工程を順にクリックすると、1周・計量・吊り上げを経て出荷される', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startLine(page);
  await page.evaluate(() => (window.DodgeChaos.game.line.enemyTimer = 1e9)); // 敵を止めて手順だけを確かめる
  await clickStation(page, 0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, 'L2-wrap.png') });
  await clickStation(page, 1);
  await clickStation(page, 2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, 'L2-crane.png') });
  await page.waitForFunction(() => window.DodgeChaos.game.line.shipped === 1, null, { timeout: 20000 });
  const product = await page.evaluate(() => window.DodgeChaos.game.line);
  assert.equal(product.score, 100);
  await page.waitForTimeout(200);
  assert.equal(await page.textContent('#hud-score'), '100');
  assert.equal(await page.textContent('#hud-shipped'), '1');
  assert.deepEqual(problems, []);
  await context.close();
});

test('L3. 飛んでくるコイルにマウスで当たると壊せる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startLine(page);
  await page.evaluate(() => (window.DodgeChaos.game.line.enemyTimer = 1e9));
  await page.mouse.move(300, 150);
  await placeEnemy(page, 900, 140);
  await page.mouse.move(900, 140, { steps: 10 });
  await page.waitForFunction(() => window.DodgeChaos.game.line.destroyed === 1, null, { timeout: 3000 });
  const s = await page.evaluate(() => ({ state: window.DodgeChaos.game.state, score: window.DodgeChaos.game.line.score }));
  assert.equal(s.state, 'playing');
  assert.equal(s.score, 10);
  assert.deepEqual(problems, []);
  await context.close();
});

test('L4. ラインのコイルが3回やられるとライン停止。記録はモードごとに残る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startLine(page);
  await page.evaluate(() => {
    const line = window.DodgeChaos.game.line;
    line.enemyTimer = 1e9;
    line.score = 120;
  });
  await page.mouse.move(40, 690);
  for (let k = 0; k < 3; k++) {
    await page.waitForFunction(
      () => window.DodgeChaos.game.line.products.some((p) => p.u < 0.95 && p.stage < 4),
      null,
      { timeout: 20000 }
    );
    const pos = await page.evaluate(() => {
      const line = window.DodgeChaos.game.line;
      const p = line.products.find((q) => q.u < 0.95 && q.stage < 4);
      return line.productPosition(p);
    });
    await placeEnemy(page, pos.x, pos.y);
    await page.waitForFunction((n) => window.DodgeChaos.game.line.lives === 2 - n, k, { timeout: 3000 });
  }
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover', null, { timeout: 5000 });
  assert.equal((await page.textContent('#gameover-title')).trim(), 'LINE STOP');
  assert.ok(await page.isVisible('#result-shipped'));
  assert.equal(await page.isVisible('#result-time'), false);
  assert.equal(await page.textContent('#result-score'), '120');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), LINE_KEY), '120');
  assert.equal(await page.evaluate(() => localStorage.getItem('dodge-chaos.best-score.v1')), null);
  await page.waitForTimeout(500); // 結果画面のフェードインが終わってから
  await page.screenshot({ path: path.join(SHOTS, 'L4-line-stop.png') });

  // RETRY は同じモード
  await page.waitForFunction(() => !document.getElementById('retry-button').disabled);
  await page.click('#retry-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.mode), 'line');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.line.lives), 3);

  // 再読み込みしてもタイトルにラインモードの記録が出る
  await page.reload();
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
  assert.equal(await page.textContent('#title-line-best'), '120');
  assert.equal(await page.textContent('#title-best'), '0');

  // よけるモードは今までどおり
  await page.mouse.move(640, 650);
  await page.click('#start-button');
  assert.equal(await page.getAttribute('body', 'data-mode'), 'dodge');
  assert.ok(await page.isVisible('#hud-time'));
  assert.equal(await page.isVisible('#hud-shipped'), false);
  assert.deepEqual(problems, []);
  await context.close();
});

test('L5. 敵が出ている状態でも重くならない', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startLine(page);
  const fps = await page.evaluate(async () => {
    const g = window.DodgeChaos.game;
    g.line.checkCollisions = () => {}; // 計測中にやられないように
    g.line.time = 240;
    g.time = 240;
    for (let i = 0; i < 12; i++) {
      g.coils.push({ id: 7000 + i, x: 100 + i * 95, y: 120 + (i % 3) * 230, vx: 2, vy: 1, r: 28, palette: i % 3, angle: i, spin: 1, age: 0, speed: 3 });
    }
    const frames = [];
    await new Promise((resolve) => {
      const start = performance.now();
      const loop = (t) => {
        frames.push(t);
        if (t - start < 2500) requestAnimationFrame(loop);
        else resolve();
      };
      requestAnimationFrame(loop);
    });
    return (1000 * (frames.length - 1)) / (frames[frames.length - 1] - frames[0]);
  });
  await page.screenshot({ path: path.join(SHOTS, 'L5-line-busy.png') });
  console.log(`  line mode fps=${fps.toFixed(1)}`);
  assert.ok(fps > 45, `fps ${fps}`);
  assert.deepEqual(problems, []);
  await context.close();
});

test('L6. Esc で一時停止し、「終了して結果を見る」で途中終了できる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  // バックエンド無しで開いたときは「アプリを終了」ボタンを出さない
  assert.equal(await page.isVisible('#quit-app-button'), false);
  await startLine(page);
  await page.evaluate(() => (window.DodgeChaos.game.line.score = 40));
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.state), 'paused');
  assert.ok(await page.isVisible('#pause-screen'));
  const t1 = await page.evaluate(() => window.DodgeChaos.game.time);
  await page.mouse.move(200, 200, { steps: 5 });
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.time), t1, '止まっていない');
  await page.screenshot({ path: path.join(SHOTS, 'L6-pause.png') });
  // Esc で再開、もう一度止めて途中終了
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.state), 'playing');
  assert.equal(await page.isVisible('#pause-screen'), false);
  await page.click('#pause-button');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.state), 'paused');
  await page.click('#finish-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover');
  assert.equal((await page.textContent('#gameover-title')).trim(), 'FINISH');
  assert.equal(await page.textContent('#result-score'), '40');
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), LINE_KEY), '40');
  await page.waitForFunction(() => !document.getElementById('title-button').disabled);
  await page.click('#title-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'title');
  assert.equal(await page.textContent('#title-line-best'), '40');
  assert.deepEqual(problems, []);
  await context.close();
});

test('L7. 制限時間を 1〜5分から選べ、次回も覚えている。時間が来たら TIME UP', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  // 既定は 3分
  assert.equal(await page.getAttribute('.limit-btn[data-minutes="3"]', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#title-line-limit'), '3分');
  await page.click('.limit-btn[data-minutes="1"]');
  assert.equal(await page.getAttribute('.limit-btn[data-minutes="1"]', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('.limit-btn[data-minutes="3"]', 'aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.line.timeLimitMinutes), 1);
  await page.screenshot({ path: path.join(SHOTS, 'L7-limit-title.png') });

  // 再読み込みしても 1分 のまま
  await page.reload();
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
  assert.equal(await page.getAttribute('.limit-btn[data-minutes="1"]', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#title-line-limit'), '1分');

  await startLine(page);
  await page.waitForTimeout(300);
  assert.match(await page.textContent('#hud-left'), /^(1:00|0:59)$/);
  // 残り数秒まで進めて、時間切れまで待つ
  await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    g.line.checkCollisions = () => {};
    g.line.score = 260;
    g.time = 57;
    g.line.time = 57;
  });
  await page.waitForTimeout(300);
  assert.ok(await page.$('#hud-left.hud-value--hurry'), '残り10秒を知らせていない');
  await page.screenshot({ path: path.join(SHOTS, 'L7-hurry.png') });
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover', null, { timeout: 8000 });
  assert.equal((await page.textContent('#gameover-title')).trim(), 'TIME UP');
  assert.equal(await page.textContent('#result-limit'), '1分');
  assert.ok(Number(await page.textContent('#result-score')) >= 260);
  const key1 = 'dodge-chaos.line-best.v1.1m';
  assert.ok(Number(await page.evaluate((k) => localStorage.getItem(k), key1)) >= 260);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), LINE_KEY), null, '3分の記録には入れない');
  await page.waitForTimeout(500); // 結果画面のフェードインが終わってから
  await page.screenshot({ path: path.join(SHOTS, 'L7-timeup.png') });

  // タイトルで 3分 に戻すと、3分の記録（まだ 0）が表示される
  await page.waitForFunction(() => !document.getElementById('title-button').disabled);
  await page.click('#title-button');
  await page.click('.limit-btn[data-minutes="3"]');
  assert.equal(await page.textContent('#title-line-best'), '0');
  await page.click('.limit-btn[data-minutes="1"]');
  assert.ok(Number(await page.textContent('#title-line-best')) >= 260);
  assert.deepEqual(problems, []);
  await context.close();
});
