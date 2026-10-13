'use strict';

/*
 * 実ブラウザ（Chromium / Playwright）での動作確認。
 *   npm install       # 初回のみ（Playwright を取得）
 *   npm run test:e2e
 *
 * GitHub Pages のプロジェクトサイトと同じく「/dodge-chaos/」というサブパスで配信し、
 * サーバー依存や絶対パスがないことも確認する。スクリーンショットは test-results/e2e/ に保存。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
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
const GAME_PAGE = 'app/templates/index.html';
const SHOTS = path.join(ROOT, 'test-results', 'e2e');
const PREFIX = '/dodge-chaos/';
const STORAGE_KEY = 'dodge-chaos.best-score.v1';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

let server;
let baseUrl;
let browser;
const requestLog = [];

// GitHub Pages 相当の静的配信（サブパス付き）
function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      requestLog.push(url.pathname);
      if (!url.pathname.startsWith(PREFIX)) {
        res.writeHead(404).end('not found');
        return;
      }
      let rel = decodeURIComponent(url.pathname.slice(PREFIX.length)) || 'index.html';
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}${PREFIX}`;
      resolve();
    });
  });
}

// ページを開き、エラーや外部通信を記録する
async function openGame(options) {
  const opts = options || {};
  const context =
    opts.context || (await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 720 } }));
  const page = await context.newPage();
  const problems = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('requestfailed', (req) => problems.push(`requestfailed: ${req.url()}`));
  page.on('response', (res) => {
    if (res.status() >= 400) problems.push(`HTTP ${res.status()}: ${res.url()}`);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith(baseUrl) && !url.startsWith('file:') && !url.startsWith('data:')) {
      problems.push(`external request: ${url}`);
    }
  });
  if (opts.initScript) await page.addInitScript(opts.initScript);
  await page.goto(opts.url || baseUrl + GAME_PAGE);
  if (opts.waitUrl) await page.waitForURL(opts.waitUrl);
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
  return { context, page, problems };
}

function snapshot(page) {
  return page.evaluate(() => {
    const g = window.DodgeChaos.game;
    return {
      state: g.state,
      time: g.time,
      score: g.score,
      width: g.width,
      height: g.height,
      player: { x: g.player.x, y: g.player.y, r: g.player.radius },
      coilCount: g.coils.length,
      spawned: g.stats.spawned,
      lastResult: g.lastResult
    };
  });
}

async function waitForState(page, states, timeout) {
  const list = [].concat(states);
  await page.waitForFunction((s) => s.includes(window.DodgeChaos.game.state), list, { timeout: timeout || 10000 });
}

async function startFromTitle(page) {
  await page.click('#start-button');
  await waitForState(page, 'playing');
}

// その場で止まってコイルに当たるのを待つ（コイルはプレイヤーを狙ってくる）
async function waitForDeath(page, x, y) {
  await page.mouse.move(x, y);
  await waitForState(page, ['dying', 'gameover'], 60000);
}

async function waitForResultButtons(page) {
  await waitForState(page, 'gameover');
  await page.waitForFunction(() => !document.getElementById('retry-button').disabled);
}

function assertNoProblems(problems) {
  assert.deepEqual(problems, [], problems.join('\n'));
}

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await startServer();
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

test('1. タイトル画面が正常に表示される', async () => {
  const { context, page, problems } = await openGame();
  assert.ok(await page.isVisible('#title-screen'));
  assert.match(await page.textContent('#game-title'), /DODGE\s*CHAOS/);
  assert.ok(await page.isVisible('#start-button'));
  assert.equal((await page.textContent('#start-button')).trim(), 'GAME START');
  assert.equal(await page.textContent('#title-best'), '0');
  assert.equal(await page.isVisible('#hud'), false);
  assert.equal(await page.isVisible('#gameover-screen'), false);
  const canvas = await page.evaluate(() => {
    const c = document.getElementById('game-canvas');
    return { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight };
  });
  assert.equal(canvas.cw, 1280);
  assert.equal(canvas.ch, 720);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, '01-title.png') });
  assertNoProblems(problems);
  await context.close();
});

test('2. ゲーム開始前にマウスを動かしてもゲームは始まらない', async () => {
  const { context, page, problems } = await openGame();
  for (let i = 0; i < 25; i++) await page.mouse.move(50 + i * 45, 40 + ((i * 97) % 640));
  await page.mouse.click(60, 650); // ボタン以外の場所をクリック
  await page.waitForTimeout(800);
  const s = await snapshot(page);
  assert.equal(s.state, 'title');
  assert.equal(s.spawned, 0);
  assert.equal(s.time, 0);
  assertNoProblems(problems);
  await context.close();
});

test('3-4. ゲームを開始し、マウスで操作でき、四辺まで移動できて画面外へ出ない', async () => {
  const { context, page, problems } = await openGame();
  let verified = false;
  for (let attempt = 0; attempt < 4 && !verified; attempt++) {
    if (attempt === 0) await startFromTitle(page);
    else {
      await waitForResultButtons(page);
      await page.click('#retry-button');
      await waitForState(page, 'playing');
    }
    assert.ok(await page.isVisible('#hud'));
    assert.equal(await page.isVisible('#title-screen'), false);

    const r = (await snapshot(page)).player.r;
    // [マウス位置, 期待するプレイヤー位置]（端ではプレイヤーの半径分だけ内側で止まる）
    const targets = [
      [[300, 200], [300, 200]],
      [[0, 0], [r, r]],
      [[1279, 0], [1280 - r, r]],
      [[1279, 719], [1280 - r, 720 - r]],
      [[0, 719], [r, 720 - r]]
    ];
    let ok = true;
    for (const [[mx, my], [ex, ey]] of targets) {
      await page.mouse.move(mx, my, { steps: 4 });
      // 追従は 0.3 秒程度で収束する。途中の位置も常に画面内であることを確認
      const t0 = Date.now();
      let s;
      for (;;) {
        s = await snapshot(page);
        if (s.state !== 'playing') break;
        assert.ok(s.player.x >= r && s.player.x <= 1280 - r, `x=${s.player.x}`);
        assert.ok(s.player.y >= r && s.player.y <= 720 - r, `y=${s.player.y}`);
        if (Math.abs(s.player.x - ex) < 1 && Math.abs(s.player.y - ey) < 1) break;
        assert.ok(Date.now() - t0 < 1000, `(${mx},${my}) へ追従しない: ${s.player.x},${s.player.y}`);
        await page.waitForTimeout(16);
      }
      if (s.state !== 'playing') {
        ok = false; // 途中でコイルに当たったらやり直し
        break;
      }
    }
    verified = ok;
  }
  assert.ok(verified, '端までの移動を確認できませんでした');
  assertNoProblems(problems);
  await context.close();
});

test('5-6. コイルが四方から出現し、プレイヤーに向かって移動する', async () => {
  const { context, page, problems } = await openGame();
  await page.mouse.move(640, 360);
  const seen = new Map();
  const deadline = Date.now() + 90000;
  let round = 0;
  while (Date.now() < deadline) {
    if (round === 0) await startFromTitle(page);
    else {
      await waitForResultButtons(page);
      await page.click('#retry-button');
      await waitForState(page, 'playing');
    }
    round++;
    // プレイヤーは中央で静止。出現直後のコイルの状態を記録する
    while ((await snapshot(page)).state === 'playing') {
      const coils = await page.evaluate(() =>
        window.DodgeChaos.game.coils.map((c) => ({
          id: c.id,
          x: c.x,
          y: c.y,
          vx: c.vx,
          vy: c.vy,
          r: c.r,
          age: c.age,
          edge: c.edge,
          tx: c.targetX,
          ty: c.targetY,
          px: window.DodgeChaos.game.player.x,
          py: window.DodgeChaos.game.player.y
        }))
      );
      for (const c of coils) {
        const key = `${round}:${c.id}`;
        if (!seen.has(key)) seen.set(key, { first: c, later: null });
        else if (c.age > 0.4 && !seen.get(key).later) seen.get(key).later = c;
      }
      await page.waitForTimeout(40);
    }
    const edges = new Set([...seen.values()].map((v) => v.first.edge));
    if (edges.size === 4 && seen.size >= 16) break;
  }

  const records = [...seen.values()];
  const edges = new Set(records.map((v) => v.first.edge));
  assert.deepEqual([...edges].sort(), ['bottom', 'left', 'right', 'top'], `edges: ${[...edges]}`);

  let approaching = 0;
  let measured = 0;
  for (const { first, later } of records) {
    // 出現位置は画面外
    if (first.age < 0.05) {
      assert.ok(first.x < 0 || first.x > 1280 || first.y < 0 || first.y > 720, JSON.stringify(first));
    }
    // 進行方向は出現時のプレイヤー位置を目安にしている（±0.2rad 以内）
    const toTarget = Math.atan2(first.ty - (first.y - first.vy * first.age), first.tx - (first.x - first.vx * first.age));
    let diff = Math.abs(Math.atan2(first.vy, first.vx) - toTarget);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    assert.ok(diff <= 0.2 + 1e-6, `heading diff ${diff}`);
    // 静止したプレイヤーとの距離が縮んでいる
    if (later) {
      measured++;
      const d0 = Math.hypot(first.x - first.px, first.y - first.py);
      const d1 = Math.hypot(later.x - later.px, later.y - later.py);
      if (d1 < d0) approaching++;
    }
  }
  assert.ok(measured >= 8, `measured=${measured}`);
  assert.equal(approaching, measured, 'プレイヤーから離れていくコイルがある');
  await page.screenshot({ path: path.join(SHOTS, '05-coils.png') });
  assertNoProblems(problems);
  await context.close();
});

test('7-8. 接触でゲームオーバーになり、スコアは生存時間に応じて増えて停止する', async () => {
  const { context, page, problems } = await openGame();
  await page.mouse.move(640, 360);
  await startFromTitle(page);

  // スコアと時間が増えていく
  const samples = [];
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(250);
    const s = await snapshot(page);
    if (s.state !== 'playing') break;
    samples.push({
      score: s.score,
      time: s.time,
      hudScore: await page.textContent('#hud-score'),
      hudTime: await page.textContent('#hud-time')
    });
  }
  assert.ok(samples.length >= 2);
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i].time > samples[i - 1].time);
    assert.ok(samples[i].score > samples[i - 1].score);
  }
  for (const s of samples) {
    assert.match(s.hudScore, /^\d+$/); // 整数表示
    assert.match(s.hudTime, /^\d+\.\ds$/);
  }

  await waitForDeath(page, 640, 360);
  // 接触した瞬間：当たったコイルが実際にプレイヤーと重なっている
  const hit = await page.evaluate(() => {
    const g = window.DodgeChaos.game;
    const cfg = window.DodgeChaos.CONFIG.coil;
    const c = g.coils.find((k) => k.id === g.lastResult.hitCoilId);
    const bx = c.x + c.r * cfg.depthX;
    const by = c.y + c.r * cfg.depthY;
    const d = Math.sqrt(window.DodgeChaos.utils.distSqPointSegment(g.player.x, g.player.y, c.x, c.y, bx, by));
    return { d, reach: c.r * cfg.hitboxScale + g.player.hitRadius };
  });
  assert.ok(hit.d < hit.reach, JSON.stringify(hit));

  const atDeath = await snapshot(page);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOTS, '07-hit.png') });
  await waitForState(page, 'gameover');
  assert.ok(await page.isVisible('#gameover-screen'));
  assert.equal(await page.isVisible('#hud'), false);
  assert.equal((await page.textContent('#gameover-title')).trim(), 'GAME OVER');
  assert.equal(await page.textContent('#result-score'), String(atDeath.lastResult.score));
  assert.equal(await page.textContent('#result-best'), String(atDeath.lastResult.best));
  assert.ok(await page.isVisible('#retry-button'));
  assert.ok(await page.isVisible('#title-button'));

  // ゲームオーバー後はスコア・時間・コイルが止まっている
  const coilsA = await page.evaluate(() => window.DodgeChaos.game.coils.map((c) => [c.x, c.y]));
  await page.waitForTimeout(500);
  const later = await snapshot(page);
  const coilsB = await page.evaluate(() => window.DodgeChaos.game.coils.map((c) => [c.x, c.y]));
  assert.equal(later.score, atDeath.score);
  assert.equal(later.time, atDeath.time);
  assert.deepEqual(coilsB, coilsA);
  assert.equal(later.spawned, atDeath.spawned);

  // マウス操作だけでは再開しない
  for (let i = 0; i < 10; i++) await page.mouse.move(100 + i * 90, 100 + i * 40);
  await page.mouse.click(80, 650);
  await page.waitForTimeout(600);
  assert.equal((await snapshot(page)).state, 'gameover');
  await page.screenshot({ path: path.join(SHOTS, '08-gameover.png') });
  assertNoProblems(problems);
  await context.close();
});

test('9. 自己ベストが保存され、再読み込み後も表示される', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const first = await openGame({ context });
  await first.page.mouse.move(640, 360);
  await startFromTitle(first.page);
  await waitForDeath(first.page, 640, 360);
  await waitForState(first.page, 'gameover');
  const result = (await snapshot(first.page)).lastResult;
  assert.ok(result.score > 0);
  assert.equal(result.isNewBest, true);
  assert.ok(await first.page.isVisible('#new-record'));
  const stored = await first.page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
  assert.equal(stored, String(result.score));

  await first.page.reload();
  await first.page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
  assert.equal(await first.page.textContent('#title-best'), String(result.score));
  assertNoProblems(first.problems);
  await context.close();
});

test('10-11. RETRY で正常に再開でき、TITLE でタイトル画面に戻れる', async () => {
  const { context, page, problems } = await openGame();
  await page.mouse.move(640, 360);
  await startFromTitle(page);
  await waitForDeath(page, 640, 360);
  await waitForResultButtons(page);

  await page.click('#retry-button');
  const s = await snapshot(page);
  assert.equal(s.state, 'playing');
  assert.ok(s.time < 0.3, `time=${s.time}`);
  assert.ok(s.score < 5);
  assert.equal(s.coilCount, 0);
  assert.ok(await page.isVisible('#hud'));
  assert.equal(await page.isVisible('#gameover-screen'), false);
  await page.waitForTimeout(500);
  assert.equal(await page.textContent('#hud-score'), String(Math.floor((await snapshot(page)).score)));

  await waitForDeath(page, 640, 360);
  await waitForResultButtons(page);
  await page.click('#title-button');
  await waitForState(page, 'title');
  assert.ok(await page.isVisible('#title-screen'));
  assert.equal(await page.isVisible('#gameover-screen'), false);
  assert.equal(await page.isVisible('#hud'), false);
  const best = await page.evaluate(() => window.DodgeChaos.game.store.best);
  assert.equal(await page.textContent('#title-best'), String(best));

  // タイトルから再度開始できる
  await startFromTitle(page);
  assertNoProblems(problems);
  await context.close();
});

test('12. 繰り返しプレイしてもループやコイル生成が重複しない', async () => {
  // requestAnimationFrame / setTimeout / setInterval の呼び出しを数える
  const initScript = () => {
    const stats = { rafCalls: 0, pending: new Set(), timeouts: 0, intervals: 0 };
    window.__frameStats = stats;
    const raf = window.requestAnimationFrame.bind(window);
    const caf = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      stats.rafCalls++;
      const id = raf((t) => {
        stats.pending.delete(id);
        cb(t);
      });
      stats.pending.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      stats.pending.delete(id);
      caf(id);
    };
    const st = window.setTimeout;
    window.setTimeout = function () {
      stats.timeouts++;
      return st.apply(window, arguments);
    };
    const si = window.setInterval;
    window.setInterval = function () {
      stats.intervals++;
      return si.apply(window, arguments);
    };
  };
  const { context, page, problems } = await openGame({ initScript });

  const rafRate = async () => {
    const a = await page.evaluate(() => window.__frameStats.rafCalls);
    await page.waitForTimeout(1000);
    const b = await page.evaluate(() => window.__frameStats.rafCalls);
    return b - a;
  };
  const baseline = await rafRate();

  await page.mouse.move(640, 360);
  const spawnsInFirstSecond = [];
  for (let round = 0; round < 5; round++) {
    if (round === 0) await startFromTitle(page);
    else {
      await page.click('#retry-button');
      await waitForState(page, 'playing');
    }
    await page.waitForTimeout(2000);
    const s = await snapshot(page);
    if (s.state === 'playing') spawnsInFirstSecond.push(s.coilCount);
    await waitForDeath(page, 640, 360);
    await waitForResultButtons(page);
  }
  const after = await rafRate();
  const stats = await page.evaluate(() => ({
    pending: window.__frameStats.pending.size,
    timeouts: window.__frameStats.timeouts,
    intervals: window.__frameStats.intervals
  }));

  assert.ok(stats.pending <= 1, `pending rAF = ${stats.pending}`);
  assert.ok(after <= baseline * 1.3 + 5, `rAF/s baseline=${baseline} after=${after}`);
  assert.equal(stats.intervals, 0);
  assert.equal(stats.timeouts, 0);
  // 開始2秒時点のコイル数は毎回少ない（生成が重複していれば増える）
  for (const n of spawnsInFirstSecond) assert.ok(n <= 3, `coils at 2s: ${spawnsInFirstSecond}`);
  console.log(`  rAF/s baseline=${baseline} after 5 rounds=${after}, coils at 2s=${spawnsInFirstSecond}`);
  assertNoProblems(problems);
  await context.close();
});

test('13. 画面サイズ変更後も正常に操作できる', async () => {
  const { context, page, problems } = await openGame();
  await page.mouse.move(640, 360);
  let verified = false;
  for (let attempt = 0; attempt < 4 && !verified; attempt++) {
    if (attempt === 0) await startFromTitle(page);
    else {
      await page.setViewportSize({ width: 1280, height: 720 });
      await waitForResultButtons(page);
      await page.click('#retry-button');
      await waitForState(page, 'playing');
    }
    await page.mouse.move(1200, 680, { steps: 3 });
    await page.waitForTimeout(250);

    await page.setViewportSize({ width: 800, height: 500 });
    await page.waitForTimeout(120);
    const small = await page.evaluate(() => {
      const g = window.DodgeChaos.game;
      const c = document.getElementById('game-canvas');
      return {
        state: g.state,
        w: g.width,
        h: g.height,
        cw: c.clientWidth,
        ch: c.clientHeight,
        bw: c.width,
        dpr: window.devicePixelRatio,
        px: g.player.x,
        py: g.player.y,
        r: g.player.radius
      };
    });
    if (small.state !== 'playing') continue;
    assert.equal(small.w, 800);
    assert.equal(small.h, 500);
    assert.equal(small.cw, 800);
    assert.equal(small.ch, 500);
    assert.equal(small.bw, Math.round(800 * Math.min(small.dpr, 2)));
    assert.ok(small.px <= 800 - small.r && small.py <= 500 - small.r, '画面外に取り残されている');

    await page.mouse.move(799, 499, { steps: 3 });
    await page.waitForTimeout(250);
    let s = await snapshot(page);
    if (s.state !== 'playing') continue;
    assert.ok(Math.abs(s.player.x - (800 - s.player.r)) < 1.5);
    assert.ok(Math.abs(s.player.y - (500 - s.player.r)) < 1.5);
    await page.screenshot({ path: path.join(SHOTS, '13-resized-small.png') });

    await page.setViewportSize({ width: 1500, height: 860 });
    await page.mouse.move(1499, 10, { steps: 3 });
    await page.waitForTimeout(250);
    s = await snapshot(page);
    if (s.state !== 'playing') continue;
    assert.equal(s.width, 1500);
    assert.ok(Math.abs(s.player.x - (1500 - s.player.r)) < 1.5);
    assert.ok(Math.abs(s.player.y - s.player.r) < 1.5);
    verified = true;
  }
  assert.ok(verified, 'リサイズ後の操作を確認できませんでした');

  // 小さい画面でもタイトル・結果画面のボタンが画面内に収まる
  await page.setViewportSize({ width: 480, height: 640 });
  await waitForDeath(page, 240, 320);
  await waitForResultButtons(page);
  const box = await page.locator('#retry-button').boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 480 && box.y + box.height <= 640);
  await page.screenshot({ path: path.join(SHOTS, '13-gameover-narrow.png') });
  assertNoProblems(problems);
  await context.close();
});

test('14. GitHub Pages で公開できる（相対パスのみ・外部通信なし・file:// でも動作）', async () => {
  requestLog.length = 0;
  // リポジトリ直下の index.html（Pages の入口）からゲーム画面へ移る
  const { context, page, problems } = await openGame({ url: baseUrl, waitUrl: '**/' + GAME_PAGE });
  await page.waitForTimeout(300);
  // バックエンド無しでは接続監視は動かない（鍵が空）
  assert.equal(await page.evaluate(() => Boolean(window.DodgeChaos.backendLink)), false);
  // サブパス配下以外へのリクエストがない（絶対パス "/css/..." などを使っていない）
  assert.ok(requestLog.length >= 10);
  for (const p of requestLog) assert.ok(p.startsWith(PREFIX), `サブパス外へのリクエスト: ${p}`);
  assertNoProblems(problems);
  await context.close();

  // index.html を直接開いた場合（file://）
  const fileUrl = pathToFileURL(path.join(ROOT, 'index.html')).href;
  const local = await openGame({ url: fileUrl, waitUrl: '**/' + GAME_PAGE });
  await local.page.mouse.move(640, 360);
  await startFromTitle(local.page);
  await local.page.waitForTimeout(1500);
  assert.ok((await snapshot(local.page)).time > 1);
  assertNoProblems(local.problems);
  await local.context.close();
});

test('補足. localStorage が使えない環境でもゲームは動作する', async () => {
  const initScript = () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError: storage disabled');
      }
    });
  };
  const { context, page, problems } = await openGame({ initScript });
  assert.equal(await page.textContent('#title-best'), '0');
  await page.mouse.move(640, 360);
  await startFromTitle(page);
  await waitForDeath(page, 640, 360);
  await waitForResultButtons(page);
  const result = (await snapshot(page)).lastResult;
  assert.equal(await page.textContent('#result-best'), String(result.best));
  await page.click('#retry-button');
  await waitForState(page, 'playing');
  assertNoProblems(problems);
  await context.close();
});

test('補足. コイルが多数でも描画が重くなりすぎない', async () => {
  const { context, page, problems } = await openGame();
  await page.mouse.move(640, 360);
  await startFromTitle(page);
  const result = await page.evaluate(async () => {
    const g = window.DodgeChaos.game;
    g.findCollision = () => null; // 計測のため無敵化
    g.spawnTimer = 1e9; // 自動出現を止めて数を固定
    g.coils.length = 0;
    for (let i = 0; i < 44; i++) {
      g.coils.push({
        id: 10000 + i,
        x: 80 + (i % 11) * 112,
        y: 90 + Math.floor(i / 11) * 160,
        vx: 3,
        vy: 2,
        r: [16, 19, 22, 25, 28, 32, 38][i % 7],
        palette: i % 3,
        angle: i,
        spin: 1,
        age: 0,
        speed: 4
      });
    }
    const renderer = g.renderer;
    const orig = renderer.render.bind(renderer);
    const times = [];
    renderer.render = (game) => {
      const t0 = performance.now();
      orig(game);
      times.push(performance.now() - t0);
    };
    const frames = [];
    await new Promise((resolve) => {
      const start = performance.now();
      const loop = (t) => {
        frames.push(t);
        if (t - start < 3000) requestAnimationFrame(loop);
        else resolve();
      };
      requestAnimationFrame(loop);
    });
    renderer.render = orig;
    times.sort((a, b) => a - b);
    const intervals = frames.slice(1).map((t, i) => t - frames[i]);
    return {
      coils: g.coils.length,
      renderMedian: times[Math.floor(times.length / 2)],
      render95: times[Math.floor(times.length * 0.95)],
      fps: 1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length)
    };
  });
  await page.screenshot({ path: path.join(SHOTS, '15-many-coils.png') });
  console.log(
    `  coils=${result.coils} render median=${result.renderMedian.toFixed(2)}ms p95=${result.render95.toFixed(
      2
    )}ms fps=${result.fps.toFixed(1)}`
  );
  assert.ok(result.renderMedian < 12, `render median ${result.renderMedian}ms`);
  assert.ok(result.fps > 45, `fps ${result.fps}`);
  assertNoProblems(problems);
  await context.close();
});
