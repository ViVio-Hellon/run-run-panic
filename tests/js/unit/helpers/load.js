'use strict';

// ブラウザ用スクリプト（DOM を使わないロジック部分）を Node の仮想環境に読み込む
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const JS_DIR = 'app/static/js';
const LOGIC_FILES = ['config.js', 'utils.js', 'storage.js', 'difficulty.js', 'spawner.js', 'assault.js', 'line-mode.js', 'maze-mode.js', 'forklift-mode.js', 'game.js'].map(
  (f) => `${JS_DIR}/${f}`
);

function loadDodgeChaos(globals) {
  // getter（例外を投げる localStorage など）をそのまま引き継ぐため記述子ごとコピー
  const sandbox = Object.defineProperties({}, Object.getOwnPropertyDescriptors(globals || {}));
  const context = vm.createContext(sandbox);
  for (const file of LOGIC_FILES) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }
  return context.DodgeChaos;
}

// localStorage と同じインターフェースのメモリ実装
function createMemoryStorage(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k)
  };
}

// 画面表示の呼び出しを記録するだけの UI
function createUiSpy() {
  const calls = [];
  const record = (name) => (...args) => calls.push({ name, args });
  return {
    calls,
    count: (name) => calls.filter((c) => c.name === name).length,
    showTitle: record('showTitle'),
    showPlaying: record('showPlaying'),
    updateHud: record('updateHud'),
    showDying: record('showDying'),
    showGameOver: record('showGameOver'),
    updateLineHud: record('updateLineHud'),
    updateMazeHud: record('updateMazeHud'),
    updateForkHud: record('updateForkHud'),
    setLineHint: record('setLineHint'),
    showPause: record('showPause'),
    hidePause: record('hidePause'),
    setResultButtonsEnabled: record('setResultButtonsEnabled')
  };
}

// requestAnimationFrame の代わり。予約中のコールバック数を確認できる
function createFrameQueue() {
  let nextId = 1;
  const pending = new Map();
  return {
    pending,
    request: (cb) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancel: (id) => pending.delete(id),
    // 予約済みのコールバックをすべて実行（ブラウザの1フレーム分）
    tick: (now) => {
      const cbs = Array.from(pending.values());
      pending.clear();
      cbs.forEach((cb) => cb(now));
    }
  };
}

function createGame(DC, options) {
  const opts = options || {};
  const storage = opts.storage || createMemoryStorage();
  const store = new DC.HighScoreStore(storage, DC.CONFIG.storageKey);
  store.load();
  const lineStore = new DC.HighScoreStore(storage, DC.LineMode.bestKey(DC.CONFIG.line, DC.CONFIG.line.timeLimitDefault));
  lineStore.load();
  const ui = opts.ui || createUiSpy();
  const frames = opts.frames || createFrameQueue();
  const game = new DC.Game({
    config: DC.CONFIG,
    store,
    lineStore,
    ui,
    width: opts.width || 1280,
    height: opts.height || 720,
    rng: opts.rng || DC.utils.createRng(opts.seed || 1),
    requestFrame: frames.request,
    cancelFrame: frames.cancel
  });
  return { game, store, lineStore, ui, frames };
}

// 一定のフレーム間隔で指定秒数だけ update を呼ぶ
function run(game, seconds, fps) {
  const dt = 1 / (fps || 60);
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) game.update(dt);
}

module.exports = { ROOT, loadDodgeChaos, createMemoryStorage, createUiSpy, createFrameQueue, createGame, run };
