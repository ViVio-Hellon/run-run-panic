/*
 * DODGE CHAOS - バックエンド（Python）との接続監視
 *
 * start_app.py から起動したときだけ動く。サーバーが HTML に鍵を埋め込むので、
 * 鍵が空（GitHub Pages や index.html の直接表示）なら何もしない。ゲーム自体は
 * ブラウザーの中で完結しているので、接続が切れても遊び続けられる。
 *
 *   心拍         … 一定間隔で POST /api/alive。サーバーは画面が残っているかを数える
 *   裏に回った   … 別のタブ・最小化。ブラウザーがタイマーを間引いても落とされないよう伝える
 *   閉じた       … sendBeacon で伝える。サーバーは猶予の後、画面が無ければ停止する
 *   接続の確認   … 心拍が2回続けて届かなければ、画面の下に帯を出して再接続・再読み込みを示す
 *   アプリを終了 … タイトル画面のボタンで、バックエンドに正常終了を頼む（stop.bat と同じ止め方）
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var meta = doc.querySelector('meta[name="app-token"]');
  var token = meta ? meta.getAttribute('content') : '';
  if (!token || !root.fetch) return; // バックエンド無しで開かれている

  var MISSES_BEFORE_OFFLINE = 2;
  var DEFAULT_PERIOD_MS = 15000;
  var screenId = (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).slice(0, 16);
  var periodMs = DEFAULT_PERIOD_MS;
  var misses = 0;
  var state = 'online'; // online / offline / restarted
  var timer = null;
  var lastTick = Date.now();
  var banner = null;

  function isVisible() {
    return doc.visibilityState !== 'hidden';
  }

  function payload(extra) {
    var body = { token: token, screen: screenId, visible: isVisible() };
    for (var k in extra) body[k] = extra[k];
    return JSON.stringify(body);
  }

  // ---------- 表示 ----------
  function buildBanner() {
    banner = doc.createElement('div');
    banner.className = 'link-banner';
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    banner.innerHTML =
      '<span class="link-banner__text"></span>' +
      '<span class="link-banner__actions">' +
      '<button type="button" class="link-banner__btn" data-act="retry">再接続を試す</button>' +
      '<button type="button" class="link-banner__btn" data-act="reload">再読み込み</button>' +
      '</span>';
    banner.addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute('data-act');
      if (act === 'retry') {
        setText('接続を確認しています…');
        beat();
      } else if (act === 'reload') {
        root.location.reload();
      }
    });
    doc.body.appendChild(banner);
  }

  function setText(text) {
    banner.querySelector('.link-banner__text').textContent = text;
  }

  function show(next) {
    state = next;
    doc.body.setAttribute('data-link', next);
    if (!banner) buildBanner();
    if (next === 'online') {
      banner.hidden = true;
      return;
    }
    var retry = banner.querySelector('[data-act="retry"]');
    if (next === 'restarted') {
      setText('サーバーが起動し直されました。画面を再読み込みしてください（ゲームはこのまま続けられます）。');
      retry.hidden = true;
    } else {
      setText('サーバー（Python）との接続が切れました。ゲームはこのまま遊べますが、終了処理と記録は行われません。' +
        '戻らない場合は Start.vbs から起動し直してください。');
      retry.hidden = false;
    }
    banner.hidden = false;
  }

  // ---------- 通信 ----------
  function beacon(extra) {
    var body = payload(extra);
    if (root.navigator && root.navigator.sendBeacon) {
      // 閉じる瞬間の fetch は捨てられることがあるが、sendBeacon はブラウザーが送り切る
      // （ヘッダーを付けられないので鍵は本文に入れる）
      if (root.navigator.sendBeacon('/api/alive', new Blob([body], { type: 'text/plain' }))) return;
    }
    root.fetch('/api/alive', { method: 'POST', body: body, keepalive: true }).catch(function () {});
  }

  function beat() {
    if (state === 'closed') return Promise.resolve();
    lastTick = Date.now();
    return root.fetch('/api/alive', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-App-Token': token },
      body: payload({})
    }).then(function (res) {
      if (res.status === 403) {
        show('restarted');
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      misses = 0;
      if (state !== 'online') show('online');
    }).catch(function () {
      if (state === 'closed') return;
      misses++;
      if (misses >= MISSES_BEFORE_OFFLINE && state !== 'restarted') show('offline');
    });
  }

  function schedule() {
    if (timer) clearInterval(timer);
    timer = setInterval(function () {
      var gap = Date.now() - lastTick;
      // 間隔が大きく空いた = PC がスリープしていた。取りこぼしとして数えない
      if (gap > Math.max(periodMs * 3, 120000)) misses = 0;
      beat();
    }, periodMs);
  }

  function comeBack() {
    misses = 0;
    beat();
  }

  // ---------- アプリを終了 ----------
  function quitApp(button) {
    button.disabled = true;
    root.fetch('/api/shutdown', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-App-Token': token },
      body: JSON.stringify({ token: token, reason: '画面の「アプリを終了」' })
    }).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok || !body.stopped) throw new Error('stop refused');
      });
    }).then(function () {
      state = 'closed';
      if (timer) clearInterval(timer);
      if (banner) banner.hidden = true;
      var title = doc.getElementById('title-screen');
      var closed = doc.getElementById('closed-screen');
      if (title) title.hidden = true;
      if (closed) closed.hidden = false;
      doc.body.setAttribute('data-link', 'closed');
    }).catch(function () {
      button.disabled = false;
      show('offline');
    });
  }

  var quitButton = doc.getElementById('quit-app-button');
  if (quitButton) {
    quitButton.hidden = false;
    quitButton.addEventListener('click', function () {
      quitApp(quitButton);
    });
  }

  // ---------- 開始 ----------
  root.fetch('/api/health', { cache: 'no-store' })
    .then(function (res) { return res.json(); })
    .then(function (h) {
      if (h && h.heartbeat_seconds > 0) periodMs = Math.round(h.heartbeat_seconds * 1000);
    })
    .catch(function () {})
    .then(function () {
      beat();
      schedule();
    });

  doc.addEventListener('visibilitychange', function () {
    if (isVisible()) comeBack();
    else beacon({ visible: false });
  });
  root.addEventListener('pagehide', function (e) {
    if (state === 'closed') return;
    // 戻る/進むの控えに入るだけなら閉じたのではない
    if (e.persisted) beacon({ visible: false });
    else beacon({ leaving: true });
  });
  root.addEventListener('pageshow', function (e) {
    if (e.persisted) comeBack();
  });
  root.addEventListener('online', comeBack);
  root.addEventListener('focus', function () {
    if (state !== 'online') comeBack();
  });

  // 動作確認用
  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  DC.backendLink = {
    screenId: screenId,
    state: function () { return state; },
    beat: beat
  };
})(window);
