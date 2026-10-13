'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDodgeChaos, createMemoryStorage } = require('./helpers/load');

const DC = loadDodgeChaos();
const KEY = DC.CONFIG.storageKey;

test('保存データがなければ自己ベストは 0', () => {
  const store = new DC.HighScoreStore(createMemoryStorage(), KEY);
  assert.equal(store.load(), 0);
});

test('保存済みの自己ベストを読み込む', () => {
  const store = new DC.HighScoreStore(createMemoryStorage({ [KEY]: '1234' }), KEY);
  assert.equal(store.load(), 1234);
});

test('壊れた保存データは 0 として扱う', () => {
  for (const raw of ['abc', '-5', 'Infinity', 'NaN', '', '{"a":1}']) {
    const store = new DC.HighScoreStore(createMemoryStorage({ [KEY]: raw }), KEY);
    assert.equal(store.load(), 0, `raw=${raw}`);
  }
  const store = new DC.HighScoreStore(createMemoryStorage({ [KEY]: '12.9' }), KEY);
  assert.equal(store.load(), 12);
});

test('自己ベストを更新したときだけ保存する', () => {
  const storage = createMemoryStorage({ [KEY]: '100' });
  const store = new DC.HighScoreStore(storage, KEY);
  store.load();
  assert.equal(store.submit(80), false);
  assert.equal(storage.getItem(KEY), '100');
  assert.equal(store.submit(150), true);
  assert.equal(store.best, 150);
  assert.equal(storage.getItem(KEY), '150');
  assert.equal(store.submit(150), false);
});

test('localStorage が例外を投げてもゲームは止まらず、メモリ上で自己ベストを保持する', () => {
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    }
  };
  const store = new DC.HighScoreStore(broken, KEY);
  assert.doesNotThrow(() => store.load());
  assert.equal(store.best, 0);
  assert.doesNotThrow(() => store.submit(50));
  assert.equal(store.best, 50);
  assert.equal(store.submit(40), false);
});

test('保存領域なし（null）でも動作する', () => {
  const store = new DC.HighScoreStore(null, KEY);
  assert.equal(store.load(), 0);
  assert.equal(store.submit(10), true);
  assert.equal(store.best, 10);
});

test('getDefaultStorage は localStorage へのアクセスが拒否されると null を返す', () => {
  const ctx ={ get localStorage() { throw new Error('SecurityError'); } };
  const DC2 = loadDodgeChaos(ctx);
  assert.equal(DC2.getDefaultStorage(), null);

  const DC3 = loadDodgeChaos({ localStorage: createMemoryStorage() });
  assert.ok(DC3.getDefaultStorage());
});
