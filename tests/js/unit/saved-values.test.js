'use strict';

// 自己ベストと制限時間を、サーバー側の保存先と突き合わせる処理（app/static/js/saved-values.js）

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../../app/static/js/saved-values.js'), 'utf8');
const BEST = 'dodge-chaos.best-score.v1';
const SETTING = 'dodge-chaos.line-settings.v1';

function open({ token = 'key', saved = {}, local = {}, ok = true } = {}) {
  const data = new Map(Object.entries(local));
  const base = {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i],
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v))
  };
  const metas = { 'app-token': token, 'app-saved': token ? JSON.stringify(saved) : '' };
  const w = {
    sent: [], beacons: [], timers: [], handlers: {}, ok, data,
    DodgeChaos: { getDefaultStorage: () => base },
    document: { querySelector: (s) => ({ getAttribute: () => metas[/"(.+)"/.exec(s)[1]] }) },
    navigator: { sendBeacon: (url, blob) => w.beacons.push(blob.text) },
    addEventListener: (name, f) => { w.handlers[name] = f; },
    setTimeout: (f) => w.timers.push(f),
    fetch: (url, opt) => {
      w.sent.push(JSON.parse(opt.body).values);
      return Promise.resolve({ ok: w.ok, status: w.ok ? 200 : 500 });
    }
  };
  vm.runInNewContext(SOURCE, { window: w, Blob: class { constructor(p) { this.text = p.join(''); } } });
  w.storage = w.DodgeChaos.getDefaultStorage();
  w.base = base;
  return w;
}

const plain = (v) => JSON.parse(JSON.stringify(v));
const settle = () => new Promise((r) => setImmediate(r));

test('鍵が無ければ何もせず、いままでの localStorage を使う', () => {
  const w = open({ token: '', local: { [BEST]: '5' } });
  assert.equal(w.storage, w.base);
  assert.equal(w.sent.length, 0);
});

test('前の版の localStorage にある記録を、保存先へ送る', () => {
  const w = open({ local: { [BEST]: '1234', [SETTING]: '{"timeLimit":5}', other: 'x' } });
  assert.deepEqual(plain(w.sent), [{ [BEST]: '1234', [SETTING]: '{"timeLimit":5}' }]);
  assert.equal(w.storage.getItem(BEST), '1234');
});

test('ポートが変わって localStorage が空でも、保存先の値で始まる', () => {
  const w = open({ saved: { [BEST]: '900', [SETTING]: '{"timeLimit":2}' } });
  assert.equal(w.storage.getItem(BEST), '900');
  assert.equal(w.storage.getItem(SETTING), '{"timeLimit":2}');
  assert.equal(w.sent.length, 0);
});

test('自己ベストは大きいほう、設定は保存先のほうを使う', () => {
  const low = open({ saved: { [BEST]: '900', [SETTING]: 'S' }, local: { [BEST]: '100', [SETTING]: 'L' } });
  assert.equal(low.storage.getItem(BEST), '900');
  assert.equal(low.storage.getItem(SETTING), 'S');
  const high = open({ saved: { [BEST]: '900' }, local: { [BEST]: '1000' } });
  assert.equal(high.storage.getItem(BEST), '1000');
  assert.deepEqual(plain(high.sent), [{ [BEST]: '1000' }]);
  const broken = open({ saved: { [BEST]: '900' }, local: { [BEST]: 'abc' } });
  assert.equal(broken.storage.getItem(BEST), '900');
});

test('届かなければ送り直し、閉じるときは残りを送り切る', async () => {
  const w = open({ ok: false });
  w.storage.setItem(BEST, '10');
  w.handlers.pagehide();
  assert.deepEqual(JSON.parse(w.beacons[0]), { token: 'key', values: { [BEST]: '10' } });
  await settle();
  w.storage.setItem(BEST, '20');
  await settle();
  w.ok = true;
  const count = w.sent.length;
  w.timers[0]();
  await settle();
  assert.deepEqual(plain(w.sent[count]), { [BEST]: '20' });
  w.beacons.length = 0;
  w.handlers.pagehide();
  assert.equal(w.beacons.length, 0);
});
