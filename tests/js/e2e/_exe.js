'use strict';

/*
 * EXE（DodgeChaos）を起こす試験の共通部分。
 * ローカル領域と設定は一時フォルダーに切り替えるので、本番の %LOCALAPPDATA% は汚さない。
 * EXE の場所: 環境変数 DODGE_EXE。無ければ target/release、target/debug の順に探す
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const NAME = process.platform === 'win32' ? 'DodgeChaos.exe' : 'DodgeChaos';
const EXE = path.resolve(
  process.env.DODGE_EXE ||
    ['release', 'debug'].map((d) => path.join(ROOT, 'target', d, NAME)).find((p) => fs.existsSync(p)) ||
    path.join(ROOT, 'target', 'release', NAME)
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Bench {
  constructor(monitoring) {
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dodge-chaos-exe-'));
    this.local = path.join(this.tmp, 'local');
    const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'app.json'), 'utf8'));
    conf.monitoring = { ...conf.monitoring, ...monitoring };
    const confPath = path.join(this.tmp, 'app.json');
    fs.writeFileSync(confPath, JSON.stringify(conf));
    this.env = { ...process.env, APP_LOCAL_DIR: this.local, APP_CONFIG_PATH: confPath, APP_QUIET: '1' };
    this.children = [];
  }

  // 起こして、標準出力に want が出るまで待つ。child.exited は終了コード
  start(args, want, env) {
    const child = spawn(EXE, args, { cwd: this.tmp, env: { ...this.env, ...env } });
    this.children.push(child);
    child.out = '';
    child.exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`起動しませんでした: ${child.out}`)), 40000);
      const check = () => {
        if (!want || !want.test(child.out)) return;
        clearTimeout(timer);
        resolve(child);
      };
      child.on('error', reject);
      child.stdout.on('data', (d) => {
        child.out += d.toString();
        check();
      });
      child.stderr.on('data', () => {});
      child.on('close', () => {
        clearTimeout(timer);
        resolve(child);
      });
    });
  }

  async browser() {
    const child = await this.start(['--browser', '--no-browser'], /起動しました: \S+\s/);
    const m = /起動しました: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(child.out);
    if (!m) throw new Error(`URL が出ません: ${child.out}`);
    child.url = m[1];
    return child;
  }

  run(...args) {
    return spawnSync(EXE, args, { cwd: this.tmp, env: this.env, encoding: 'utf8', timeout: 60000 });
  }

  state() {
    const file = path.join(this.local, 'runtime', 'state.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  }

  saved() {
    const file = path.join(this.local, 'data', 'saved.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).values : null;
  }

  // 動いているものを終わらせる（1件の失敗が、次の試験を巻き添えにしないように）
  async stopAll() {
    for (const c of this.children) if (c.exitCode === null && c.signalCode === null) c.kill();
    await Promise.all(this.children.map((c) => c.exited));
    this.children = [];
  }

  async close() {
    await this.stopAll();
    // 窓の部品（WebView2）は EXE より少し遅れて終わり、その間もファイルを書く。
    // 一覧から取り直して消す。消せないままなら、部品が残っているので失敗にする
    for (const end = Date.now() + 20000; ; await sleep(300)) {
      try {
        fs.rmSync(this.tmp, { recursive: true, force: true });
        return;
      } catch (e) {
        if (Date.now() > end) throw e;
      }
    }
  }
}

function exitedWithin(child, ms) {
  return Promise.race([child.exited.then(() => true), sleep(ms).then(() => false)]);
}

async function health(url) {
  return (await fetch(`${url}api/health`)).json();
}

// 条件がそろうまで待つ
async function until(what, check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`待っても来ません: ${what}`);
    await sleep(100);
  }
}

// ページを開く。Windows の PC 側の通信の空きが足りないとき（ERR_NO_BUFFER_SPACE。相手には届いていない）だけ、
// 開き直す。ほかの失敗はそのまま失敗にする
async function open(page, url) {
  for (let left = 3; ; left--) {
    try {
      return await page.goto(url);
    } catch (e) {
      if (!left || !/ERR_NO_BUFFER_SPACE/.test(e.message)) throw e;
      console.log(`# 開き直します: ${e.message.split('\n')[0]}`);
      await sleep(2000);
    }
  }
}

// 心拍の返事を受け取ってから画面を閉じる（送っている最中の心拍と、閉じた知らせを重ねない）
async function closePage(page) {
  await page.waitForResponse((r) => r.url().endsWith('/api/alive'));
  await page.close();
}

module.exports = { closePage, open, Bench, EXE, ROOT, exitedWithin, health, sleep, until };
