/*
 * DODGE CHAOS - 自己ベストと制限時間を、サーバー側の保存先にも残す
 *
 * localStorage は「http://127.0.0.1:番号」ごとに分かれているので、ポートの番号が変わると
 * 空に見える。そこで、サーバーから開かれたときだけ、同じ値をサーバーの保存先
 * （%LOCALAPPDATA%\DodgeChaos\data\saved.json）にも書き、開くたびに両方を突き合わせる。
 *
 *   自己ベスト … 大きいほうを残す（どちらかが古くても、記録は下がらない）
 *   設定       … サーバー側にあればそれを使う。無ければ localStorage の値を送る
 *
 * 鍵が空（GitHub Pages や index.html の直接表示）なら何もしない。いままでどおり localStorage だけを使う。
 * storage.js の getDefaultStorage を差し替えるだけなので、ゲーム側の読み書きは変わらない。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var doc = root.document;
  var PREFIX = 'dodge-chaos.';
  var RETRY_MS = 5000;

  function metaContent(name) {
    var meta = doc.querySelector('meta[name="' + name + '"]');
    return meta ? meta.getAttribute('content') : '';
  }

  var token = metaContent('app-token');
  if (!token || !root.fetch) return; // サーバー無しで開かれている

  function isSetting(key) {
    return key.indexOf('settings') >= 0;
  }

  // 自己ベストとして読める値だけを扱う（壊れた値で、残っている記録を上書きしない）
  function normalize(key, raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (isSetting(key)) return String(raw);
    var n = Number(raw);
    return isFinite(n) && n >= 0 ? String(Math.floor(n)) : null;
  }

  function pick(key, server, local) {
    if (server === null) return local;
    if (local === null || isSetting(key)) return server;
    return Number(local) > Number(server) ? local : server;
  }

  function readServerValues() {
    try {
      var value = JSON.parse(metaContent('app-saved') || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (e) {
      return {};
    }
  }

  function localKeys(storage) {
    var keys = [];
    try {
      for (var i = 0; storage && i < storage.length; i++) {
        var key = storage.key(i);
        if (key && key.indexOf(PREFIX) === 0) keys.push(key);
      }
    } catch (e) {
      return [];
    }
    return keys;
  }

  function readLocal(storage, key) {
    try {
      return storage ? storage.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function writeLocal(storage, key, value) {
    try {
      if (storage) storage.setItem(key, value);
    } catch (e) {
      // 書けなくても、サーバー側には残る
    }
  }

  var base = DC.getDefaultStorage();
  var server = readServerValues();
  var values = {};
  var pending = {};  // まだ送っていない値
  var inflight = {}; // 送ったが、届いたか分からない値
  var retryTimer = null;

  // ---------- 送る ----------
  function hasAny(map) {
    for (var key in map) return true;
    return false;
  }

  function unsent() {
    var all = {};
    var key;
    for (key in inflight) all[key] = inflight[key];
    for (key in pending) all[key] = pending[key];
    return all;
  }

  // 1つずつ順に送る（古い設定が新しい設定の後に届かないように）
  function send() {
    if (hasAny(inflight) || !hasAny(pending)) return;
    inflight = pending;
    pending = {};
    root.fetch('/api/saved', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-App-Token': token },
      keepalive: true,
      body: JSON.stringify({ values: inflight })
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      inflight = {};
      send();
    }).catch(function () {
      // 届かなかった分を戻して、少し後にもう一度送る（その間に新しい値が入っていればそちらを使う）
      pending = unsent();
      inflight = {};
      if (retryTimer === null) {
        retryTimer = root.setTimeout(function () {
          retryTimer = null;
          send();
        }, RETRY_MS);
      }
    });
  }

  // ---------- 突き合わせる ----------
  var keys = Object.keys(server).concat(localKeys(base));
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (key in values) continue;
    var fromServer = normalize(key, server[key]);
    var fromLocal = normalize(key, readLocal(base, key));
    var kept = pick(key, fromServer, fromLocal);
    if (kept === null) continue;
    values[key] = kept;
    if (kept !== fromLocal) writeLocal(base, key, kept);
    if (kept !== fromServer) pending[key] = kept;
  }
  send();

  // localStorage と同じ形の入れ物。書いたら、両方に残す
  var storage = {
    getItem: function (name) {
      return name in values ? values[name] : readLocal(base, name);
    },
    setItem: function (name, value) {
      values[name] = String(value);
      writeLocal(base, name, values[name]);
      if (name.indexOf(PREFIX) === 0) {
        pending[name] = values[name];
        send();
      }
    }
  };

  root.addEventListener('pagehide', function () {
    // 届いたと分かっていない値を、閉じる瞬間に送り切る（同じ値が2回届いても結果は変わらない）
    var rest = unsent();
    if (!hasAny(rest) || !root.navigator.sendBeacon) return;
    var body = JSON.stringify({ token: token, values: rest });
    root.navigator.sendBeacon('/api/saved', new Blob([body], { type: 'text/plain' }));
  });

  DC.getDefaultStorage = function () {
    return storage;
  };
})(window);
