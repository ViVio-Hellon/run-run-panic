'use strict';

/*
 * 連携契約 v1（docs/連携契約_v1.md）と、起動・停止・失敗の伝え方。
 * Windows では contract/contract_check.ps1 が原本の確認をする。こちらは手元（Linux + Xvfb）でも動く。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Bench, exitedWithin, health, sleep, until } = require('./_exe');

const LAUNCHER = ['--launcher-protocol', '1'];
const MODES = { desktop: [], browser: ['--browser'] };
const READY = /"event":"(ready|error)".*\n/;
let bench;

test.beforeEach(() => { bench = new Bench({}); });
test.afterEach(async () => { bench.run('--stop', '--force'); await bench.close(); });

const events = (child) => child.out.trim().split('\n').map((l) => JSON.parse(l));

function status(code, state) {
  const r = bench.run('--status');
  assert.equal(r.stdout.trim().split('\n').length, 1);
  const s = JSON.parse(r.stdout);
  assert.deepEqual([r.status, s.state, s.protocol, s.app_id], [code, state, 1, 'dodge-chaos']);
  return s;
}

// pid が待ち受けているポート（Linux は /proc、Windows は netstat）
function listening(pid) {
  if (process.platform === 'win32') {
    return spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }).stdout.split('\n')
      .map((l) => l.trim().split(/\s+/)).filter((c) => c[3] === 'LISTENING' && c[4] === String(pid));
  }
  const inodes = ['/proc/net/tcp', '/proc/net/tcp6'].filter(fs.existsSync)
    .flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').slice(1))
    .map((l) => l.trim().split(/\s+/)).filter((c) => c[3] === '0A').map((c) => `socket:[${c[9]}]`);
  return fs.readdirSync(`/proc/${pid}/fd`).map((f) => {
    try { return fs.readlinkSync(`/proc/${pid}/fd/${f}`); } catch (e) { return ''; }
  }).filter((l) => inodes.includes(l));
}

for (const mode of ['desktop', 'browser']) {
  const other = mode === 'desktop' ? 'browser' : 'desktop';

  test(`L1-${mode}. 起動・通知・状態・2つ目・別モード・停止`, async () => {
    status(1, 'stopped');
    const child = await bench.start([...MODES[mode], ...LAUNCHER], READY);
    const [ready] = events(child);
    assert.deepEqual([ready.protocol, ready.event, ready.app_id, ready.mode, ready.pid, ready.reused],
      [1, 'ready', 'dodge-chaos', mode, child.pid, false]);
    if (mode === 'browser') {
      assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
      const h = await health(ready.url);
      assert.deepEqual([h.app_id, h.pid, h.ready], ['dodge-chaos', child.pid, true]);
      assert.match(bench.run('--status', '--text').stdout, /ブラウザ版が使えます\(http:\/\/127\.0\.0\.1:\d+\/\)/);
    } else {
      assert.equal('url' in ready, false);
      assert.deepEqual(listening(child.pid), [], 'デスクトップ版がポートを開いている');
    }
    const s = status(0, 'ready');
    assert.deepEqual([s.mode, s.pid, s.url], [mode, child.pid, ready.url]);

    const second = await bench.start([...MODES[mode], ...LAUNCHER], READY);
    assert.equal(await second.exited, 0);
    assert.deepEqual([events(second)[0].reused, events(second)[0].pid, events(second)[0].url], [true, child.pid, ready.url]);

    const wrong = await bench.start([...MODES[other], ...LAUNCHER], READY);
    assert.notEqual(await wrong.exited, 0);
    assert.equal(events(wrong)[0].code, 'already_running_other_mode');

    child.stdout.destroy(); // ランチャーが先に終わった
    await sleep(500);
    status(0, 'ready');

    const stop = bench.run('--stop');
    assert.equal(stop.status, 0, stop.stdout);
    assert.match(stop.stdout, /終了しました/);
    assert.equal(await exitedWithin(child, 5000), true);
    status(1, 'stopped');
    assert.equal(bench.run('--stop').status, 0);
  });
}

test('L2. 処理中は止めず 3 を返し、--force なら止める', async () => {
  const child = await bench.start(LAUNCHER, READY, { LAUNCHER_CONTRACT_TEST_BUSY: '1' });
  status(0, 'busy');
  const stop = bench.run('--stop');
  assert.equal(stop.status, 3);
  assert.match(stop.stdout, /^処理中/);
  assert.equal(await exitedWithin(child, 500), false);
  assert.equal(bench.run('--stop', '--force').status, 0);
  assert.equal(await exitedWithin(child, 5000), true);
});

test('L3. 設定が壊れていれば、理由を伝えて終わる（--status と --stop は使える）', async () => {
  fs.writeFileSync(bench.env.APP_CONFIG_PATH, '{"app_id": "dodge-chaos"');
  for (const mode of ['desktop', 'browser']) {
    const child = await bench.start([...MODES[mode], ...LAUNCHER], READY);
    assert.equal(await child.exited, 1);
    assert.equal(events(child)[0].code, 'config_error');
  }
  const check = bench.run('--check');
  assert.equal(check.status, 1);
  assert.match(check.stderr, /設定ファイルを読めません/);
  assert.equal(bench.run('--status').status, 1);
  assert.equal(bench.run('--stop').status, 0);
});

test('L4. 残った記録・落ちた後でも、止めた扱いになり、起動できる', async () => {
  const child = await bench.browser();
  child.kill('SIGKILL');
  await child.exited;
  assert.ok(bench.state(), '落ちたので記録が残っている');
  status(1, 'stopped');
  // 番号が別のプログラムに使い回された記録・壊れた記録
  const file = path.join(bench.local, 'runtime', 'state.json');
  for (const text of [JSON.stringify({ pid: process.pid, started: 1, state: 'ready', mode: 'browser', url: 'http://127.0.0.1:1/' }), '{"pid"']) {
    fs.writeFileSync(file, text);
    status(1, 'stopped');
    assert.equal(bench.run('--stop', '--force').status, 0);
  }
  fs.writeFileSync(path.join(bench.local, 'runtime', 'instance.json'), '{"pid": 1, "port": 1'); // 前の版の壊れた記録
  const again = await bench.browser();
  assert.equal((await health(again.url)).pid, again.pid);
  assert.equal(fs.existsSync(path.join(bench.local, 'runtime', 'instance.json')), false);
});

test('L5. 固まって答えないときは、--force なら止まり、起動し直せる', { skip: process.platform === 'win32' && 'プロセスの一時停止が使えない' }, async () => {
  const child = await bench.browser();
  child.kill('SIGSTOP');
  assert.equal(bench.run('--stop', '--force').status, 0);
  assert.equal(await exitedWithin(child, 3000), true);
  await bench.browser();
});

test('L6. 単独で2つ目を起こすと、動いている方の URL を出して 0 で終わる', async () => {
  const child = await bench.browser();
  const r = bench.run('--browser', '--no-browser');
  assert.equal(r.status, 0);
  assert.ok(r.stdout.includes(`すでに起動しています。ブラウザーを開きます: ${child.url}`), r.stdout);
  assert.equal(bench.run('--stop', '--status').stdout.includes('ブラウザ版が使えます'), true);
});

test('L7. 診断とログ', async () => {
  const r = bench.run('--check');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /実行環境の確認: 問題ありません/);
  assert.match(bench.run('--version').stdout, /^DODGE CHAOS \d+\.\d+\.\d+\s*$/);
  await bench.browser();
  bench.run('--stop');
  const logs = path.join(bench.local, 'logs');
  const text = await until('終了のログ', () => {
    const t = fs.readdirSync(logs).filter((f) => /^\d{8}\.log$/.test(f)).map((f) => fs.readFileSync(path.join(logs, f), 'utf8')).join('');
    return t.includes('終了しました（停止の頼み）') && t;
  });
  for (const line of text.trim().split('\n')) assert.match(line, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3} \[\d+\] app\.\w+ (INFO|WARNING|ERROR) /);
});
