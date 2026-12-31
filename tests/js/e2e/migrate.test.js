'use strict';

/*
 * 前の版（Python）で遊んだ自己ベストが、Rust 版へ引き継がれることを、本物の前の版を動かして確かめる。
 *   1.8.2（ブランチ before-rust） → 1.9.0（引き継ぎの版） → いまの EXE
 *
 * 前の版は git の履歴から一時フォルダーへ取り出す（このリポジトリの中には Python を置かない）。
 * Python か履歴が無ければ飛ばす。MIGRATION_REQUIRED=1 なら飛ばさずに失敗にする。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
const { Bench, ROOT, exitedWithin, health, until, open } = require('./_exe');

const V182 = '1614f12';
const V190 = 'cee09e4';
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const git = (...args) => spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' });

const missing =
  spawnSync(PYTHON, ['--version']).status !== 0 ? 'Python が無い' :
  git('cat-file', '-e', `${V190}^{commit}`).status !== 0 ? 'git の履歴が無い' : false;

// 遊んだ人の記録（モードと制限時間ごと）
const RECORDS = { 'dodge-chaos.best-score.v1': '4321' };
for (const mode of ['line', 'maze', 'fork']) {
  for (let m = 1; m <= 5; m++) RECORDS[`dodge-chaos.${mode}-best.v1.${m}m`] = String(m * 100 + mode.length);
}
RECORDS['dodge-chaos.line-settings.v1'] = '{"timeLimit":5}';

test('M1. 1.8.2 の自己ベストが、1.9.0 を経て、ポートの変わる Rust 版に残る', { skip: process.env.MIGRATION_REQUIRED ? false : missing }, async () => {
  const bench = new Bench({});
  const env = { ...bench.env, PYTHONIOENCODING: 'utf-8' };
  delete env.APP_CONFIG_PATH; // 前の版は、前の版の設定（ポート 8765）で動かす
  const profile = await chromium.launchPersistentContext(path.join(bench.tmp, 'profile'));

  async function old(commit) {
    const dir = path.join(bench.tmp, commit);
    const zip = path.join(bench.tmp, `${commit}.tar`);
    assert.equal(git('archive', '-o', zip, commit).status, 0);
    fs.mkdirSync(dir);
    assert.equal(spawnSync('tar', ['-xf', `../${commit}.tar`], { cwd: dir }).status, 0);
    const child = spawn(PYTHON, ['start_app.py', '--no-browser'], { cwd: dir, env });
    bench.children.push(child);
    child.exited = new Promise((r) => child.on('exit', r));
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.url = await until(`${commit} の起動`, () => (/起動しました: (\S+)/.exec(out) || [])[1], 30000);
    return child;
  }

  try {
    // 1.8.2: ブラウザーの保存領域だけに残っている
    const first = await old(V182);
    const a = await profile.newPage();
    await open(a, first.url);
    await a.evaluate((r) => Object.entries(r).forEach(([k, v]) => localStorage.setItem(k, v)), RECORDS);
    await a.close();
    assert.equal(bench.saved(), null);
    assert.equal(await exitedWithin(first, 20000), true, '1.8.2 が終わらない');

    // 1.9.0: 同じポートで開くと、保存先へ写る
    const bridge = await old(V190);
    assert.equal(bridge.url, first.url);
    const b = await profile.newPage();
    await open(b, bridge.url);
    const saved = await until('保存先への写し', () => bench.saved());
    assert.deepEqual(saved, RECORDS);
    const file = path.join(bench.local, 'data', 'saved.json');
    const bytes = fs.readFileSync(file);

    // Rust 版: 1.9.0 が動いたままでも、止めてから始まる
    const now = await bench.browser();
    assert.equal(await exitedWithin(bridge, 1000), true, '前の版が残っている');
    assert.notEqual(now.url, bridge.url);
    assert.equal((await health(now.url)).app_id, 'dodge-chaos');
    const c = await profile.newPage();
    await open(c, now.url);
    await c.waitForFunction(() => window.DodgeChaos && window.DodgeChaos.game);
    const best = await c.evaluate(() => {
      const g = window.DodgeChaos.game;
      return [g.store.best, g.lineStore.best, g.mazeStore.best, g.forkStore.best];
    });
    assert.deepEqual(best, [4321, 504, 504, 504]);
    assert.deepEqual(fs.readFileSync(file), bytes, '開いただけで保存先が変わった');
    await b.close();
    await c.close();
  } finally {
    await profile.close();
    bench.run('--stop', '--force');
    await bench.close();
  }
});
