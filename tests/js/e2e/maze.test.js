'use strict';

/*
 * 電流イライラ棒（SHOCK MAZE モード）の実ブラウザーでの確認。
 *   npm run test:e2e
 * 実際のマウス操作で通電し、通路をたどって進み、壁に触れて ビリッ となるところまで確かめる。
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
const MAZE_KEY = 'dodge-chaos.maze-best.v1.3m'; // 制限時間（既定 3分）ごとの自己ベスト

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

async function startMaze(page, { coils } = {}) {
  await page.mouse.move(640, 650);
  await page.click('#maze-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
  // 通路の判定を確かめるときは、コイルを出さない（当たると結果が揺れるため）
  if (!coils) await page.evaluate(() => (window.DodgeChaos.game.maze.updateCoilSpawn = () => {}));
}

function layout(page) {
  return page.evaluate(() => {
    const L = window.DodgeChaos.game.maze.layout();
    return { points: L.points, cum: L.cum, total: L.total, half: L.half, checkpoints: L.checkpoints };
  });
}

// プレイヤーがカーソルに追いつくまで待つ（GOAL して結果画面になったら待たない）
function catchUp(page) {
  return page.waitForFunction(() => {
    const g = window.DodgeChaos.game;
    if (g.state !== 'playing') return true;
    return Math.hypot(g.player.x - g.pointer.x, g.player.y - g.pointer.y) < 3;
  });
}

// 通電する場所へマウスを動かして、通電するまで待つ
async function arm(page) {
  const t = await page.evaluate(() => window.DodgeChaos.game.maze.target());
  await page.mouse.move(t.x, t.y, { steps: 12 });
  await page.waitForFunction(() => window.DodgeChaos.game.maze.armed);
}

// 中心線に沿って、実際のマウスで長さ sTo まで進む。角では追いつくのを待ってから曲がる
async function walk(page, L, sTo) {
  const step = 7;
  let s = await page.evaluate(() => window.DodgeChaos.game.maze.progress);
  let seg = 1;
  while (seg < L.points.length && L.cum[seg] <= s) seg++;
  while (s < sTo) {
    const next = Math.min(sTo, s + step, seg < L.cum.length ? L.cum[seg] : sTo);
    const i = Math.min(seg, L.points.length - 1);
    const a = L.points[i - 1];
    const b = L.points[i];
    const len = L.cum[i] - L.cum[i - 1];
    const t = len > 0 ? (next - L.cum[i - 1]) / len : 1;
    await page.mouse.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    await page.waitForTimeout(12);
    s = next;
    if (seg < L.cum.length && s >= L.cum[seg] - 1e-6) {
      await catchUp(page); // 角
      seg++;
    }
  }
  await catchUp(page);
}

function state(page) {
  return page.evaluate(() => {
    const g = window.DodgeChaos.game;
    const m = g.maze;
    return { state: g.state, armed: m.armed, lives: m.lives, course: m.courseIndex, cleared: m.cleared, checkpoint: m.checkpoint, progress: m.progress, score: m.score };
  });
}

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
});

test('M1. タイトルから SHOCK MAZE を選ぶと、通路と専用の表示が出る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  assert.ok(await page.isVisible('#maze-button'));
  assert.equal(await page.textContent('#title-maze-best'), '0');
  assert.equal(await page.textContent('#title-maze-limit'), '3分');
  await startMaze(page);
  assert.equal(await page.getAttribute('body', 'data-mode'), 'maze');
  assert.ok(await page.isVisible('#hud-course'));
  assert.equal(await page.textContent('#hud-course'), '1/3');
  assert.equal(await page.textContent('#hud-progress'), '0%');
  assert.equal(await page.isVisible('#hud-time'), false);
  assert.equal(await page.isVisible('#hud-shipped'), false);
  assert.equal(await page.locator('#hud-maze-lives .hud-life:not(.hud-life--lost)').count(), 3);
  // 通電するまでは時間が進まない
  await page.waitForTimeout(600);
  assert.equal(await page.textContent('#hud-maze-left'), '3:00');
  await page.screenshot({ path: path.join(SHOTS, 'm1-maze-start.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

test('M2. マウスで START に合わせると通電し、通路をたどると進み具合とチェックポイントが進む', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startMaze(page);
  await arm(page);
  const L = await layout(page);
  await walk(page, L, L.checkpoints[1].s + 20);
  const s = await state(page);
  assert.equal(s.lives, 3, '通路の中を進んだのに ビリッ となった');
  assert.equal(s.checkpoint, 1);
  assert.ok(s.armed);
  await page.waitForTimeout(100);
  const shown = Number((await page.textContent('#hud-progress')).replace('%', ''));
  assert.ok(shown >= 34, `進み具合の表示 ${shown}%`);
  assert.notEqual(await page.textContent('#hud-maze-left'), '3:00', '通電したのに時間が進まない');
  await page.screenshot({ path: path.join(SHOTS, 'm2-maze-progress.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

test('M3. 壁に触れると ビリッ。チェックポイントへ戻すと通電し直せる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startMaze(page);
  await arm(page);
  const L = await layout(page);
  await walk(page, L, L.checkpoints[1].s + 30);
  // 通路から外へ（コース1の2本目の縦の通路は、左右が壁）
  const p = await page.evaluate(() => ({ x: window.DodgeChaos.game.player.x, y: window.DodgeChaos.game.player.y }));
  await page.mouse.move(p.x, p.y + L.half * 4, { steps: 6 });
  await page.waitForFunction(() => window.DodgeChaos.game.maze.lives === 2);
  let s = await state(page);
  assert.equal(s.armed, false);
  assert.equal(await page.locator('#hud-maze-lives .hud-life--lost').count(), 1);
  await page.screenshot({ path: path.join(SHOTS, 'm3-maze-shock.png') });
  await arm(page);
  s = await state(page);
  assert.ok(s.armed);
  assert.equal(s.checkpoint, 1);
  assert.deepEqual(problems, []);
  await context.close();
});

test('M4. 3コースをマウスでたどり切ると ALL CLEAR。自己ベストが残る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startMaze(page);
  for (let k = 0; k < 3; k++) {
    await arm(page);
    const L = await layout(page);
    await walk(page, L, L.total);
    if (k < 2) {
      await page.waitForFunction((n) => window.DodgeChaos.game.maze.courseIndex === n, k + 1);
      assert.equal(await page.textContent('#hud-course'), `${k + 2}/3`);
    }
  }
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover');
  assert.equal(await page.textContent('#gameover-title'), 'ALL CLEAR');
  assert.equal(await page.textContent('#result-course'), '3/3');
  assert.ok(await page.isVisible('#result-limit'));
  assert.equal(await page.isVisible('#result-shipped'), false);
  const score = Number(await page.textContent('#result-score'));
  assert.ok(score > 4500, `得点 ${score}`);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), MAZE_KEY), String(score));
  await page.screenshot({ path: path.join(SHOTS, 'm4-maze-clear.png') });
  await page.waitForTimeout(500);
  await page.click('#title-button');
  assert.equal(await page.textContent('#title-maze-best'), String(score));
  assert.deepEqual(problems, []);
  await context.close();
});

test('M5. 通電中は外からコイルが飛んでくる。制限時間はタイトルで選んだもの', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await page.click('.limit-btn[data-minutes="2"]');
  assert.equal(await page.textContent('#title-maze-limit'), '2分');
  await startMaze(page, { coils: true });
  assert.equal(await page.textContent('#hud-maze-left'), '2:00');
  await arm(page);
  await page.waitForFunction(() => window.DodgeChaos.game.stats.spawned >= 1, null, { timeout: 10000 });
  const first = await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    const c = g.coils[0] || null;
    return c && { x: c.x, y: c.y, edge: c.edge, w: g.width, h: g.height, age: c.age };
  });
  if (first && first.age < 0.2) {
    const outside = first.x < 0 || first.x > first.w || first.y < 0 || first.y > first.h;
    assert.ok(outside, `画面の中から出てきた ${JSON.stringify(first)}`);
  }
  assert.deepEqual(problems, []);
  await context.close();
});
