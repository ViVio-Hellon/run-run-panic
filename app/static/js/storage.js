/*
 * DODGE CHAOS - 自己ベストの保存（localStorage）
 * 保存領域が使えない環境（プライベートモード等）でも例外を外へ出さず、
 * その場合はページを開いている間だけメモリ上で自己ベストを保持する。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});

  // 使用可能な localStorage を返す。使えなければ null
  function getDefaultStorage() {
    try {
      var storage = root.localStorage;
      if (!storage) return null;
      var probe = '__dodge_chaos_probe__';
      storage.setItem(probe, '1');
      storage.removeItem(probe);
      return storage;
    } catch (e) {
      return null;
    }
  }

  function parseScore(raw) {
    if (raw === null || raw === undefined || raw === '') return 0;
    var n = Number(raw);
    if (!isFinite(n) || n < 0) return 0;
    return Math.floor(n);
  }

  function HighScoreStore(storage, key) {
    this.storage = storage || null;
    this.key = key;
    this.best = 0;
  }

  // 保存済みの自己ベストを読み込む。読めなければ 0（またはメモリ上の値）
  HighScoreStore.prototype.load = function () {
    var stored = 0;
    if (this.storage) {
      try {
        stored = parseScore(this.storage.getItem(this.key));
      } catch (e) {
        stored = 0;
      }
    }
    if (stored > this.best) this.best = stored;
    return this.best;
  };

  // 今回のスコアを登録する。自己ベストを更新したら true
  HighScoreStore.prototype.submit = function (score) {
    var value = parseScore(score);
    if (value <= this.best) return false;
    this.best = value;
    this.persist();
    return true;
  };

  HighScoreStore.prototype.persist = function () {
    if (!this.storage) return false;
    try {
      this.storage.setItem(this.key, String(this.best));
      return true;
    } catch (e) {
      return false;
    }
  };

  // 小さな設定（JSON）の読み書き。読めない・書けないときは例外を出さずに既定値で続ける
  function readSetting(storage, key, fallback) {
    if (!storage) return fallback;
    try {
      var raw = storage.getItem(key);
      if (raw === null || raw === undefined) return fallback;
      var value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeSetting(storage, key, value) {
    if (!storage) return false;
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  DC.readSetting = readSetting;
  DC.writeSetting = writeSetting;
  DC.getDefaultStorage = getDefaultStorage;
  DC.HighScoreStore = HighScoreStore;
})(typeof window !== 'undefined' ? window : globalThis);
