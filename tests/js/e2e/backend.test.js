'use strict';

/*
 * Python のバックエンド（start_app.py）から起動したときの実ブラウザーでの確認。
 *   npm run test:e2e
 *
 * ローカル領域と設定は一時フォルダーに切り替えるので、本番の %LOCALAPPDATA% は汚さない。
 * 心拍・自動終了の間隔は短くした設定で動かす。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('Playwright が見つかりません。先に `npm install` を実行してください。');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SHOTS = path.join(ROOT, 'test-results', 'e2e');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

let browser;
let tmp;
let env;
let port;
const children = [];

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function startBackend() {
  const child = spawn(PYTHON, [path.join(ROOT, 'start_app.py'), '--no-browser'], { cwd: tmp, env });
  children.push(child);
  child.exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('起動しませんでした: ' + out)), 20000);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('起動しました')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (d) => (out += d.toString()));
  });
}

function runTool(script, ...args) {
  return spawnSync(PYTHON, [path.join(ROOT, script), ...args], { cwd: tmp, env, encoding: 'utf8' });
}

async function health() {
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  return res.json();
}

function exitedWithin(child, ms) {
  return Promise.race([child.exited.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))]);
}

async function openPage(context) {
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    // サーバーを止めた後の通信失敗はブラウザーが自動で記録する（想定どおり）
    if (msg.type() === 'error' && !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(msg.text())) {
      problems.push(`console.error: ${msg.text()}`);
    }
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game && window.DodgeChaos.backendLink);
  return { page, problems };
}

test.before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodge-chaos-backend-'));
  port = await freePort();
  const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'app.json'), 'utf8'));
  conf.server.port = port;
  conf.server.port_retry = 0;
  // 心拍1秒・無応答6秒で終了・スリープの見分け2秒・スリープ明けは15秒待つ（本番は 15 / 600 / 30 / 300）
  conf.monitoring = { heartbeat_seconds: 1, idle_exit_seconds: 6, close_grace_seconds: 1.5, sleep_gap_seconds: 2, resume_grace_seconds: 15 };
  const confPath = path.join(tmp, 'app.json');
  fs.writeFileSync(confPath, JSON.stringify(conf));
  env = { ...process.env, APP_LOCAL_DIR: path.join(tmp, 'local'), APP_CONFIG_PATH: confPath, PYTHONIOENCODING: 'utf-8' };
  browser = await chromium.launch();
});

test.after(async () => {
  if (browser) await browser.close();
  for (const child of children) if (child.exitCode === null) child.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('B1. バックエンドから配信したゲームが動き、心拍で画面が数えられる', async () => {
  const child = await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await openPage(context);
  const token = await page.getAttribute('meta[name="app-token"]', 'content');
  assert.ok(token && token.length > 10, '鍵が埋め込まれていない');
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await health()).screens, 1);

  // ゲームはそのまま遊べる
  await page.mouse.move(640, 360);
  await page.click('#start-button');
  await page.waitForTimeout(800);
  const s = await page.evaluate(() => ({ state: window.DodgeChaos.game.state, time: window.DodgeChaos.game.time }));
  assert.ok(s.time > 0.3);
  assert.equal(await page.isVisible('.link-banner'), false);
  await page.screenshot({ path: path.join(SHOTS, 'B1-backend-play.png') });

  // 2つ目のタブを開いて1つ閉じても、バックエンドは止まらない
  const second = await openPage(context);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await health()).screens, 2);
  await second.page.close({ runBeforeUnload: true });
  assert.equal(await exitedWithin(child, 4000), false, '画面が残っているのに止まった');

  // 最後の画面を閉じたら、猶予の後に止まる
  await page.close();
  assert.equal(await exitedWithin(child, 8000), true, '画面を閉じても止まらない');
  assert.equal(await child.exited, 0);
  assert.equal(fs.existsSync(path.join(tmp, 'local', 'runtime', 'instance.json')), false);
  assert.deepEqual(problems.concat(second.problems), []);
  await context.close();
});

test('B2. バックエンドが止まると帯で知らせ、起動し直すと再読み込みを促す', async () => {
  await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await openPage(context);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');

  const stopped = runTool('process_manager.py');
  assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'offline', null, { timeout: 8000 });
  assert.ok(await page.isVisible('.link-banner'));
  assert.match(await page.textContent('.link-banner'), /接続が切れました/);
  await page.screenshot({ path: path.join(SHOTS, 'B2-offline-banner.png') });

  // 接続が切れてもゲームは続けられる
  await page.mouse.move(640, 360);
  await page.click('#start-button');
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => window.DodgeChaos.game.time > 0.2));

  // 起動し直すと鍵が変わるので、古い画面には再読み込みを促す
  const again = await startBackend();
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'restarted', null, { timeout: 8000 });
  assert.match(await page.textContent('.link-banner'), /再読み込み/);
  await page.reload();
  await page.waitForFunction(() => window.DodgeChaos.backendLink && window.DodgeChaos.backendLink.state() === 'online');
  assert.equal(await page.isVisible('.link-banner'), false);
  assert.deepEqual(problems, []);
  await context.close();
  assert.equal(await exitedWithin(again, 8000), true);
});

test('B3. タイトルの「アプリを終了」でバックエンドが止まる', async () => {
  const child = await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await openPage(context);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');
  assert.ok(await page.isVisible('#quit-app-button'));
  await page.click('#quit-app-button');
  await page.waitForSelector('#closed-screen', { state: 'visible' });
  assert.equal(await page.isVisible('#title-screen'), false);
  assert.equal(await exitedWithin(child, 8000), true, 'バックエンドが止まらない');
  assert.equal(await child.exited, 0);
  assert.equal(fs.existsSync(path.join(tmp, 'local', 'runtime', 'instance.json')), false);
  // 止めた後に「接続が切れました」の帯は出さない
  await page.waitForTimeout(2500);
  assert.equal(await page.isVisible('.link-banner'), false);
  await page.screenshot({ path: path.join(SHOTS, 'B3-closed.png') });
  assert.deepEqual(problems, []);
  await context.close();
});

// ---------------------------------------------------------------------
// スリープ・タブの休止で、バックエンドが誤って終了しないこと
// ---------------------------------------------------------------------

// ページの中で: 心拍などの問い合わせを止める（タブが休止・凍結した状態）／戻す
const BLOCK = () => {
  window.__fetch = window.__fetch || window.fetch;
  window.fetch = () => new Promise(() => {});
};
const UNBLOCK = () => {
  if (window.__fetch) window.fetch = window.__fetch;
};
// ページの中で: タブが裏に回った（ブラウザーと同じく visibilitychange を出す）
const HIDE = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
};

// このテストから起動したプロセス（Chromium とバックエンド）の pid を、子孫までたどって集める
function descendants(rootPid) {
  const rows = spawnSync('ps', ['-e', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .stdout.trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const found = [];
  const queue = [rootPid];
  while (queue.length) {
    const p = queue.shift();
    for (const [c, pp] of rows) {
      if (pp === p) {
        found.push(c);
        queue.push(c);
      }
    }
  }
  return found.filter((p) => p > 1 && p !== process.pid);
}

function signalAll(pids, sig) {
  for (const p of pids) {
    try {
      process.kill(p, sig);
    } catch (e) {
      // すでに終わったプロセスは気にしない
    }
  }
}

const POSIX = process.platform !== 'win32';

test('B4. スリープ明けにブラウザーの心拍が無応答の時間より遅れて戻っても、バックエンドは終了しない', { skip: !POSIX && 'プロセスの一時停止が使えない' }, async () => {
  const child = await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const { page, problems } = await openPage(context);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');
  // スリープ: ブラウザーの問い合わせが止まり、PC 全体（バックエンドも Chromium も）が止まる
  await page.evaluate(BLOCK);
  const pids = descendants(process.pid);
  assert.ok(pids.includes(child.pid));
  signalAll(pids, 'SIGSTOP');
  await new Promise((r) => setTimeout(r, 4000)); // スリープの見分け（2秒）より長く
  signalAll(pids, 'SIGCONT');
  // 戻ってからも、ブラウザーの心拍は無応答の時間（6秒）より長く戻らない
  assert.equal(await exitedWithin(child, 9000), false, 'スリープ明けに誤って終了した');
  await page.evaluate(UNBLOCK);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');
  assert.equal(await exitedWithin(child, 3000), false);
  assert.equal((await health()).screens, 1);
  assert.deepEqual(problems, []);
  // 閉じれば、今までどおり猶予の後に止まる（次のテストのために止めておく）
  await page.close();
  assert.equal(await exitedWithin(child, 8000), true, '閉じても止まらない');
  await context.close();
});

// 起動待機・起動失敗の画面（loading.html）を開く。バックエンドの準備は終わっているので、
// 準備中の応答を返して、この画面のまま置いておく
async function openLoadingScreen(context) {
  const lock = JSON.parse(fs.readFileSync(path.join(tmp, 'local', 'runtime', 'instance.json'), 'utf8'));
  const html = fs
    .readFileSync(path.join(ROOT, 'loading.html'), 'utf8')
    .replace('<meta name="app-token" content="" />', `<meta name="app-token" content="${lock.token}" />`);
  const page = await context.newPage();
  await page.route('**/__loading', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.route('**/api/health', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ready: false, stage: '準備しています', heartbeat_seconds: 1 }) })
  );
  await page.goto(`http://127.0.0.1:${port}/__loading`);
  await page.waitForTimeout(1500); // 心拍が届いて、画面として数えられる
  return page;
}

test('B5. 起動待機の画面が裏に回ってから問い合わせが止まっても、バックエンドは終了しない', { skip: !POSIX && 'lock の場所が違う' }, async () => {
  const child = await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await openLoadingScreen(context);
  assert.equal((await health()).screens, 1);
  await page.evaluate(HIDE);
  await page.waitForTimeout(300); // 裏に回った合図（sendBeacon）が届く
  await page.evaluate(BLOCK);
  assert.equal(await exitedWithin(child, 10000), false, '裏に回った画面の休止で誤って終了した');
  // テスト用の差し替え（route）を外してから閉じる。差し替え中のページは、閉じるときに
  // 送りかけの通信を Playwright が打ち切ることがあり、閉じた合図が届かないため
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close(); // 閉じた合図（pagehide → sendBeacon）で止まる
  assert.equal(await exitedWithin(child, 8000), true, '閉じても止まらない');
  await context.close();
});

test('B6. 対照: 表示中の起動待機の画面から応答が途絶えたら、保険としてバックエンドは終了する', { skip: !POSIX && 'lock の場所が違う' }, async () => {
  const child = await startBackend();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await openLoadingScreen(context);
  await page.evaluate(BLOCK);
  assert.equal(await exitedWithin(child, 12000), true, '応答が途絶えても終了しない');
  await context.close();
});

test('B7. 自己ベストと制限時間が保存先に残り、ブラウザーの保存領域が空でも戻る', async () => {
  const child = await startBackend();
  const saved = path.join(tmp, 'local', 'data', 'saved.json');
  const first = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // 前の版（localStorage だけ）で遊んでいた状態
  await first.addInitScript(() => {
    if (localStorage.length) return;
    localStorage.setItem('dodge-chaos.best-score.v1', '4321');
    localStorage.setItem('dodge-chaos.maze-best.v1.5m', '777');
    localStorage.setItem('dodge-chaos.line-settings.v1', '{"timeLimit":5}');
  });
  const a = await openPage(first);
  await a.page.waitForTimeout(500);
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')).values, {
    'dodge-chaos.best-score.v1': '4321',
    'dodge-chaos.maze-best.v1.5m': '777',
    'dodge-chaos.line-settings.v1': '{"timeLimit":5}'
  });
  // 保存領域が空のブラウザー（ポートの番号が変わったときと同じ）
  const second = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const b = await openPage(second);
  const seen = await b.page.evaluate(() => {
    const g = window.DodgeChaos.game;
    return [g.store.best, g.mazeStore.best];
  });
  assert.deepEqual(seen, [4321, 777]);
  assert.deepEqual(a.problems.concat(b.problems), []);
  await a.page.close();
  await b.page.close();
  assert.equal(await exitedWithin(child, 8000), true);
  await first.close();
  await second.close();
});
