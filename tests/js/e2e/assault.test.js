'use strict';

/*
 * 時間とともに激しくなる攻撃（一斉攻撃・追尾）の実ブラウザーでの確認。
 *   npm run test:e2e
 * 予告の帯・カーテンのすき間・追尾の印を実際に描いて、エラーが出ないこと、
 * 予告の後に実際に飛んでくることを確かめる（待ち時間を省くため、経過時間は進めておく）。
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

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
});

test('A1. GAME START: カーテンの予告（赤い帯と緑のすき間）が出て、その後に壁のように押し寄せる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await page.mouse.move(640, 600);
  await page.click('#start-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
  await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    g.findCollision = () => null; // 見るための試験。やられないようにする
    g.time = 150; // 経過時間を進めておく
    const a = g.assault;
    a.plan = function (time) {
      return { type: 'curtain', edges: [0], left: 1.2, total: 1.2, time, parts: [this.planCurtain(0, this.params(time))] };
    };
    a.timer = 0;
  });
  await page.waitForFunction(() => !!window.DodgeChaos.game.assault.warning);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, 'a1-curtain-warning.png') });
  await page.waitForFunction(() => window.DodgeChaos.game.coils.some((c) => c.volley === 'curtain'));
  const n = await page.evaluate(() => window.DodgeChaos.game.coils.filter((c) => c.volley === 'curtain').length);
  assert.ok(n >= 10, `カーテンのコイル ${n}`);
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(SHOTS, 'a1-curtain.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

test('A2. GAME START: 追尾するコイルには赤い印が付き、プレイヤーの方へ曲がる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await page.mouse.move(640, 600);
  await page.click('#start-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
  await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    g.findCollision = () => null;
    g.assault.enabled = false;
    g.coils.push({ id: 9100, x: -30, y: 120, vx: 230, vy: 0, r: 24, palette: 1, angle: 0, spin: 1, age: 0, speed: 230, homing: { until: 1.8, turn: 1.4 }, ref: 'player' });
  });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, 'a2-homing.png') });
  const vy = await page.evaluate(() => window.DodgeChaos.game.coils.find((c) => c.id === 9100).vy);
  assert.ok(vy > 40, `曲がらない vy=${vy}`);
  assert.deepEqual(problems, []);
  await context.close();
});

test('A3. PACKING LINE: 一斉攻撃の予告の後、ラインのコイルを狙って飛んでくる', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await open(context);
  await page.mouse.move(640, 650);
  await page.click('#line-button');
  await page.waitForFunction(() => window.DodgeChaos.game.state === 'playing');
  // ラインのコイルがやられて減らないようにしてから、並ぶのを待つ
  await page.evaluate(() => (window.DodgeChaos.game.line.checkCollisions = () => {}));
  await page.waitForFunction(() => window.DodgeChaos.game.line.products.length >= 2, null, { timeout: 20000 });
  await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    g.line.time = 150; // 経過時間を進めておく（制限時間 3分より前）
    g.time = 150;
    g.line.assault.timer = 0;
  });
  await page.waitForFunction(() => !!window.DodgeChaos.game.line.assault.warning);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, 'a3-line-warning.png') });
  await page.waitForFunction(() => window.DodgeChaos.game.coils.some((c) => c.volley));
  const aimed = await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    const ids = new Set(g.line.products.map((p) => p.id));
    const v = g.coils.filter((c) => c.volley);
    return { n: v.length, aimed: v.filter((c) => ids.has(c.ref)).length };
  });
  assert.ok(aimed.n >= 3);
  assert.ok(aimed.aimed >= aimed.n - 1);
  assert.deepEqual(problems, []);
  await context.close();
});
