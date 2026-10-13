/*
 * DODGE CHAOS - 起動処理
 * 各部品を組み立て、マウス・ウィンドウサイズ・タブ切り替えのイベントをつなぐ。
 */
(function (root) {
  'use strict';

  var DC = root.DodgeChaos;
  var cfg = DC.CONFIG;

  function boot() {
    var doc = root.document;
    var canvas = doc.getElementById('game-canvas');
    var renderer = new DC.Renderer(canvas, cfg);
    var ui = new DC.UI(doc);
    var store = new DC.HighScoreStore(DC.getDefaultStorage(), cfg.storageKey);
    store.load();

    if (root.matchMedia) {
      renderer.reducedMotion = root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    var game = new DC.Game({
      config: cfg,
      store: store,
      renderer: renderer,
      ui: ui,
      width: root.innerWidth,
      height: root.innerHeight,
      requestFrame: root.requestAnimationFrame.bind(root),
      cancelFrame: root.cancelAnimationFrame.bind(root)
    });

    function applySize() {
      var w = Math.max(1, root.innerWidth);
      var h = Math.max(1, root.innerHeight);
      var dpr = Math.min(root.devicePixelRatio || 1, cfg.maxDevicePixelRatio);
      renderer.resize(w, h, dpr);
      game.resize(w, h);
    }

    applySize();
    root.addEventListener('resize', applySize);

    root.addEventListener(
      'mousemove',
      function (e) {
        var rect = canvas.getBoundingClientRect();
        game.setPointer(e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: true }
    );

    doc.addEventListener('visibilitychange', function () {
      game.resetFrameClock();
    });

    ui.bind({
      onStart: function () {
        game.startGame();
      },
      onRetry: function () {
        game.startGame();
      },
      onTitle: function () {
        game.goToTitle();
      }
    });

    ui.showTitle(store.best);
    game.startLoop();

    // 動作確認・デバッグ用に参照を公開（ゲームの動作には不要）
    DC.game = game;
  }

  if (root.document.readyState === 'loading') {
    root.document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
