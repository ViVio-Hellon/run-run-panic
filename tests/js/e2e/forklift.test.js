'use strict';

/*
 * フォークリフト運搬（FORKLIFT モード）の実ブラウザーでの確認。
 *   npm run test:e2e
 * 実際のマウス操作でフォークリフトを誘導し、コイルを差して運び、出荷するまでを確かめる。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { forkRoute } = require('../unit/helpers/forklift-route');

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
const FORK_KEY = 'dodge-chaos.fork-best.v1.3m'; // 制限時間（既定 3分）ごとの自己ベスト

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
  // 自動運転の経由地の関数（テスト用。ゲームの動作には関係しない）
  await page.addScriptTag({ content: 'window.forkRoute = ' + forkRoute.toString() + ';' });
  return { page, problems };
}

async function startFork(page) {
  await page.mouse.move(640, 650);
  await page.click('#fork-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
}

/*
 * 次にマウスを置く場所をページの中で求める（単体テストの自動運転と同じ経由地。
 * 経由地の関数 helpers/forklift-route.js をページに入れて使う）。
 * 最後はコイル・出荷口の上にカーソルを置く。
 * speedOf: 運んでいる間の速さ（'mid' 適正の真ん中 / 'fast' 速すぎ）/ special: 狭所エリアを抜けて高得点の出荷口へ
 */
function nextPointer(page, speedOf, special) {
  return page.evaluate(
    ([mode, toSpecial]) => {
      const g = window.DodgeChaos.game;
      const fork = g.fork;
      const F = window.DodgeChaos.CONFIG.forklift;
      const L = fork.layout();
      const t = fork.truck;
      window.__forkRoute = window.__forkRoute || { key: '', idx: 0, pts: [] };
      const r = window.__forkRoute;
      const key = (fork.load ? 'L' + fork.target : 'E') + fork.delivered + ':' + fork.lives;
      if (r.key !== key) {
        r.key = key;
        r.idx = 0;
        r.pts = window.forkRoute(fork, L, F, toSpecial);
      }
      // 通り過ぎた経由地は飛ばす
      let wp = r.pts[Math.min(r.idx, r.pts.length - 1)];
      while (!wp.final && Math.hypot(wp.x - t.x, wp.y - t.y) < 40 * L.s && r.idx < r.pts.length - 1) wp = r.pts[++r.idx];
      if (wp.final) return { x: wp.x, y: wp.y };
      const band = fork.load && fork.load.band;
      let speed = band ? (mode === 'fast' ? band.max * 1.5 : (band.min + band.max) / 2) : 230 * L.s;
      if (fork.inHazard(L)) speed = (fork.load ? 70 : 110) * L.s;
      const dist = L.nose + fork.distanceFor(speed, L);
      const a = Math.atan2(wp.y - t.y, wp.x - t.x);
      return { x: t.x + Math.cos(a) * dist, y: t.y + Math.sin(a) * dist };
    },
    [speedOf || 'mid', !!special]
  );
}

// 条件がそろうまで、実際のマウスで誘導する
async function guide(page, until, { speedOf, special, timeout = 40000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await page.evaluate(until)) return true;
    const p = await nextPointer(page, speedOf, special);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(16);
  }
  return page.evaluate(until);
}

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
});

test('F1. タイトルから FORKLIFT を選ぶと、床とフォークリフトと専用の表示が出る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  assert.ok(await page.isVisible('#fork-button'));
  assert.equal(await page.textContent('#title-fork-best'), '0');
  assert.equal(await page.textContent('#title-fork-limit'), '3分');
  await startFork(page);
  assert.equal(await page.getAttribute('body', 'data-mode'), 'fork');
  assert.ok(await page.isVisible('#hud-delivered'));
  assert.equal(await page.textContent('#hud-delivered'), '0');
  assert.equal(await page.isVisible('#hud-time'), false);
  assert.equal(await page.isVisible('#hud-course'), false);
  assert.equal(await page.locator('#hud-fork-lives .hud-life:not(.hud-life--lost)').count(), 3);
  const coils = await page.evaluate(() => window.DodgeChaos.game.fork.coils.filter((c) => c.refill <= 0).length);
  assert.equal(coils, 3);
  await page.screenshot({ path: path.join(SHOTS, 'f1-fork-start.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

test('F2. マウスでコイルに誘導して差し、適正速度で運んで出荷できる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startFork(page);
  assert.ok(await guide(page, () => !!window.DodgeChaos.game.fork.load), '持ち上げられない');
  await guide(page, () => window.DodgeChaos.game.fork.truck.v > 60);
  await page.screenshot({ path: path.join(SHOTS, 'f2-fork-carry.png') });
  assert.ok(await guide(page, () => window.DodgeChaos.game.fork.delivered >= 1), '出荷できない');
  const s = await page.evaluate(() => {
    const f = window.DodgeChaos.game.fork;
    return { lives: f.lives, score: f.score, bumps: f.bumps, ratio: f.lastDelivery.ratio };
  });
  assert.equal(s.lives, 3, 'ミスした');
  assert.ok(s.score >= 150, `得点 ${s.score}`);
  assert.ok(s.ratio > 0.7, `適正の割合 ${s.ratio}`);
  await page.waitForTimeout(100);
  assert.equal(await page.textContent('#hud-delivered'), '1');
  assert.equal(await page.textContent('#hud-score'), String(s.score));
  assert.deepEqual(problems, []);
  await context.close();
});

test('F3. 運んでいる間にマウスで先へ引っぱりすぎると、重大ヒヤリの後に運搬事故。結果に内訳が出る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startFork(page);
  assert.ok(await guide(page, () => !!window.DodgeChaos.game.fork.load));
  assert.ok(await guide(page, () => window.DodgeChaos.game.fork.misses.drop >= 1, { speedOf: 'fast' }), '落ちない');
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#hud-fork-lives .hud-life--lost').count(), 1);
  // 落ちる前に「重大ヒヤリ」、落ちて「運搬事故」
  const acc = await page.evaluate(() => ({ ...window.DodgeChaos.game.fork.accidents }));
  assert.equal(acc.nearMiss, 1, '落ちる寸前の重大ヒヤリが数えられていない');
  assert.equal(acc.accident, 1);
  assert.equal(await page.evaluate(() => window.DodgeChaos.game.fork.banner && window.DodgeChaos.game.fork.banner.label), '運搬事故');
  await page.screenshot({ path: path.join(SHOTS, 'f3-fork-drop.png') });
  // 結果画面に事故の内訳が出る
  await page.keyboard.press('Escape');
  await page.click('#finish-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover');
  assert.ok(await page.isVisible('#result-accidents'));
  assert.equal(await page.textContent('#result-accidents b[data-kind="accident"]'), '1');
  assert.equal(await page.textContent('#result-accidents b[data-kind="nearMiss"]'), '1');
  assert.equal(await page.textContent('#result-accidents b[data-kind="late"]'), '0');
  await page.waitForTimeout(600); // 結果画面が出そろってから
  await page.screenshot({ path: path.join(SHOTS, 'f3-fork-result.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

test('F4. 途中で終了すると結果に出荷数が出て、自己ベストが制限時間ごとに残る', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startFork(page);
  assert.ok(await guide(page, () => window.DodgeChaos.game.fork.delivered >= 1));
  await page.keyboard.press('Escape');
  await page.click('#finish-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'gameover');
  assert.equal(await page.textContent('#gameover-title'), 'FINISH');
  assert.equal(await page.textContent('#result-delivered'), '1');
  assert.ok(await page.isVisible('#result-limit'));
  assert.equal(await page.isVisible('#result-course'), false);
  const score = Number(await page.textContent('#result-score'));
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), FORK_KEY), String(score));
  await page.waitForTimeout(500);
  await page.click('#title-button');
  assert.equal(await page.textContent('#title-fork-best'), String(score));
  assert.deepEqual(problems, []);
  await context.close();
});

test('F5. 狭所エリアをマウスですり抜けて、高得点の出荷口に出荷できる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await startFork(page);
  assert.ok(await guide(page, () => !!window.DodgeChaos.game.fork.load));
  assert.ok(
    await guide(page, () => window.DodgeChaos.game.fork.specialDelivered >= 1, { special: true, timeout: 60000 }),
    '高得点の出荷口に出せない'
  );
  const s = await page.evaluate(() => {
    const f = window.DodgeChaos.game.fork;
    return { lives: f.lives, score: f.score, acc: { ...f.accidents }, special: f.lastDelivery.special };
  });
  assert.equal(s.lives, 3, 'ミスした');
  assert.equal(s.special, true);
  assert.ok(s.score >= 250, `得点 ${s.score}`);
  assert.equal(s.acc.accident, 0);
  await page.screenshot({ path: path.join(SHOTS, 'f5-fork-special.png') });
  assert.deepEqual(problems, []);
  await context.close();
});
