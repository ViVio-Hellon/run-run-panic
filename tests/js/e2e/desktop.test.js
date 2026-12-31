'use strict';

/*
 * デスクトップ版の窓（WebView2）を実際に操作する。Windows だけ（GitHub Actions）。
 * WebView2 の遠隔操作の口は、試験の環境変数で開けたときだけ開く。EXE 自身はポートを開かない。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright');
const { Bench, ROOT, exitedWithin, until } = require('./_exe');

const BEST = 'dodge-chaos.best-score.v1';
const SHOTS = path.join(ROOT, 'test-results', 'e2e');

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function openWindow(bench) {
  const port = await freePort();
  const child = await bench.start(['--launcher-protocol', '1'], /"event":"ready"/, {
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`
  });
  const remote = await until('窓への接続', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null), 30000);
  const page = await until('画面', () => remote.contexts()[0].pages()[0]);
  await page.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game && window.DodgeChaos.backendLink);
  return { child, remote, page };
}

test('D1. 窓で遊び、自己ベストと制限時間が残り、「アプリを終了」で終わる', { skip: process.platform !== 'win32' && 'Windows だけ' }, async () => {
  const bench = new Bench({});
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(path.join(bench.local, 'data'), { recursive: true });
  fs.writeFileSync(path.join(bench.local, 'data', 'saved.json'), JSON.stringify({ values: { [BEST]: '1', 'dodge-chaos.maze-best.v1.3m': '777' } }));
  try {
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
  } finally {
    bench.run('--stop', '--force');
    await bench.close();
  }
});
