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
  conf.monitoring = { heartbeat_seconds: 1, idle_exit_seconds: 6, close_grace_seconds: 1.5 };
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
  await page.close({ runBeforeUnload: true });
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
