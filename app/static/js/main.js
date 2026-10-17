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
    var storage = DC.getDefaultStorage();
    var store = new DC.HighScoreStore(storage, cfg.storageKey);
    store.load();
    // 梱包ラインの自己ベストは制限時間ごと。選んだ制限時間はブラウザーに保存する
    var lineStores = {};
    function lineStoreFor(minutes) {
      if (!lineStores[minutes]) {
        lineStores[minutes] = new DC.HighScoreStore(storage, DC.LineMode.bestKey(cfg.line, minutes));
        lineStores[minutes].load();
      }
      return lineStores[minutes];
    }
    // イライラ棒も、制限時間（梱包ラインと共通）ごとに自己ベストを持つ
    var mazeStores = {};
    function mazeStoreFor(minutes) {
      if (!mazeStores[minutes]) {
        mazeStores[minutes] = new DC.HighScoreStore(storage, DC.MazeMode.bestKey(cfg.maze, minutes));
        mazeStores[minutes].load();
      }
      return mazeStores[minutes];
    }
    var forkStores = {};
    function forkStoreFor(minutes) {
      if (!forkStores[minutes]) {
        forkStores[minutes] = new DC.HighScoreStore(storage, DC.ForkliftMode.bestKey(cfg.forklift, minutes));
        forkStores[minutes].load();
      }
      return forkStores[minutes];
    }
    var lineSettings = DC.readSetting(storage, cfg.line.settingsKey, {});
    var lineLimit = DC.LineMode.normalizeLimit(cfg.line, lineSettings.timeLimit);
    var lineStore = lineStoreFor(lineLimit);
    var mazeStore = mazeStoreFor(lineLimit);
    var forkStore = forkStoreFor(lineLimit);

    if (root.matchMedia) {
      renderer.reducedMotion = root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    var game = new DC.Game({
      config: cfg,
      store: store,
      lineStore: lineStore,
      mazeStore: mazeStore,
      forkStore: forkStore,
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

    // ラインモードで工程をクリックする（左ボタンを押した瞬間に反応させる）
    root.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      var rect = canvas.getBoundingClientRect();
      game.setPointer(e.clientX - rect.left, e.clientY - rect.top);
      game.click(e.clientX - rect.left, e.clientY - rect.top);
    });

    // Esc（または P）で一時停止・再開
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
        if (game.togglePause()) e.preventDefault();
      }
    });

    doc.addEventListener('visibilitychange', function () {
      // 別のタブに切り替えたら止めておく（戻ったときにいきなりやられないように）
      if (doc.visibilityState === 'hidden') game.pause();
      game.resetFrameClock();
    });

    game.setLineTimeLimit(lineLimit, lineStore, mazeStore, forkStore);

    ui.bind({
      onLimit: function (minutes) {
        if (game.state !== 'title') return;
        var m = DC.LineMode.normalizeLimit(cfg.line, minutes);
        game.setLineTimeLimit(m, lineStoreFor(m), mazeStoreFor(m), forkStoreFor(m));
        DC.writeSetting(storage, cfg.line.settingsKey, { timeLimit: m });
        ui.showLineLimit(m, game.lineStore.best, game.mazeStore.best, game.forkStore.best);
      },
      onStart: function (mode) {
        game.startGame(mode);
      },
      onRetry: function () {
        game.startGame();
      },
      onTitle: function () {
        game.goToTitle();
      },
      onPause: function () {
        game.pause();
      },
      onResume: function () {
        game.resume();
      },
      onFinish: function () {
        game.finishRun();
      }
    });

    ui.showTitle(store.best, lineStore.best, mazeStore.best, forkStore.best);
    ui.showLineLimit(lineLimit, lineStore.best, mazeStore.best, forkStore.best);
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
