'use strict';

/*
 * デスクトップ版の窓（WebView2）を実際に操作する。Windows だけ（GitHub Actions）。
 * WebView2 の遠隔操作の口は、Actions の中だけで WebView2 のポリシー（レジストリ）を使って開ける。
 * EXE には試験用の口を作らない。番号は環境変数 DESKTOP_DEBUG_PORT で受け取る（無ければ飛ばす）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
const { Bench, ROOT, exitedWithin, until } = require('./_exe');

const BEST = 'dodge-chaos.best-score.v1';
const SHOTS = path.join(ROOT, 'test-results', 'e2e');

const PORT = process.env.DESKTOP_DEBUG_PORT;

async function openWindow(bench) {
  const child = await bench.start(['--launcher-protocol', '1'], /"event":"ready"/);
  let last;
  const remote = await until('窓への接続', () => chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch((e) => { last = e; }), 30000).catch((e) => {
    const ps = "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | ForEach-Object { $_.CommandLine }";
    const seen = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).stdout;
    throw new Error(`${e.message}\n${last && last.message}\n${seen}`);
  });
  const page = await until('画面', () => remote.contexts()[0].pages()[0]);
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game && window.DodgeChaos.backendLink);
  return { child, remote, page };
}

test('D1. 窓で遊び、自己ベストと制限時間が残り、「アプリを終了」で終わる', { skip: !PORT && 'Windows の Actions だけ' }, async (t) => {
  const bench = new Bench({});
  // 片付けの失敗で本体の失敗が隠れないよう、finally ではなく後始末に置く
  t.after(() => bench.close());
  t.after(() => bench.run('--stop', '--force'));
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(path.join(bench.local, 'data'), { recursive: true });
  fs.writeFileSync(path.join(bench.local, 'data', 'saved.json'), JSON.stringify({ values: { [BEST]: '1', 'dodge-chaos.maze-best.v1.3m': '777' } }));
  const { child, page } = await openWindow(bench);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  assert.equal(new URL(page.url()).host, 'app.localhost');
  assert.deepEqual(await page.evaluate(() => [window.DodgeChaos.game.store.best, window.DodgeChaos.game.mazeStore.best]), [1, 777]);
  await page.waitForFunction(() => window.DodgeChaos.backendLink.state() === 'online');

  // 制限時間を選ぶと、保存先に残る
  await page.click('.limit-btn[data-minutes="5"]');
  await until('制限時間の保存', () => bench.saved()['dodge-chaos.line-settings.v1'] === '{"timeLimit":5}');

  // 遊んで、途中で終えると、自己ベストが残る
  await page.click('#start-button');
  await page.mouse.move(400, 300);
  await page.waitForFunction(() => window.DodgeChaos.game.score > 1);
  await page.screenshot({ path: path.join(SHOTS, 'D1-desktop-play.png') });
  await page.keyboard.press('Escape');
  await page.click('#finish-button');
  const best = await page.evaluate(() => window.DodgeChaos.game.store.best);
  assert.ok(best > 1);
  await until('自己ベストの保存', () => bench.saved()[BEST] === String(best));

  await page.click('#title-button');
  await page.click('#quit-app-button');
  assert.equal(await exitedWithin(child, 10000), true, '「アプリを終了」で終わらない');
  assert.equal(await child.exited, 0);
  assert.equal(bench.state(), null);
  assert.deepEqual(problems, []);

  // もう一度開いても残っている
  const again = await openWindow(bench);
  assert.equal(await again.page.evaluate(() => window.DodgeChaos.game.store.best), best);
  assert.equal(bench.run('--stop').status, 0);
  assert.equal(await exitedWithin(again.child, 5000), true);
});
