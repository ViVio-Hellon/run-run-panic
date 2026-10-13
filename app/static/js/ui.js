/*
 * DODGE CHAOS - 画面表示（タイトル / HUD / ゲームオーバー）
 * HTML 要素の表示切り替えとテキスト更新だけを担当する。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});

  function formatTime(seconds) {
    return (Math.floor(seconds * 10) / 10).toFixed(1) + 's';
  }

  function UI(doc) {
    var $ = function (id) {
      return doc.getElementById(id);
    };
    this.doc = doc;
    this.body = doc.body;
    this.el = {
      title: $('title-screen'),
      gameOver: $('gameover-screen'),
      hud: $('hud'),
      titleBest: $('title-best'),
      hudScore: $('hud-score'),
      hudTime: $('hud-time'),
      hudBest: $('hud-best'),
      resultScore: $('result-score'),
      resultTime: $('result-time'),
      resultBest: $('result-best'),
      newRecord: $('new-record'),
      startButton: $('start-button'),
      retryButton: $('retry-button'),
      titleButton: $('title-button')
    };
    this.hudCache = { score: -1, time: '', best: -1 };
  }

  UI.formatTime = formatTime;

  UI.prototype.bind = function (handlers) {
    var el = this.el;
    el.startButton.addEventListener('click', function () {
      handlers.onStart();
    });
    el.retryButton.addEventListener('click', function () {
      handlers.onRetry();
    });
    el.titleButton.addEventListener('click', function () {
      handlers.onTitle();
    });
  };

  UI.prototype.setState = function (state) {
    this.body.setAttribute('data-state', state);
  };

  UI.prototype.showTitle = function (best) {
    this.el.titleBest.textContent = String(best);
    this.el.title.hidden = false;
    this.el.gameOver.hidden = true;
    this.el.hud.hidden = true;
    this.setState('title');
  };

  UI.prototype.showPlaying = function () {
    this.el.title.hidden = true;
    this.el.gameOver.hidden = true;
    this.el.hud.hidden = false;
    this.hudCache = { score: -1, time: '', best: -1 };
    this.setState('playing');
    // ボタンにフォーカスが残っているとキー入力で誤操作するので外す
    if (this.doc.activeElement && this.doc.activeElement.blur) this.doc.activeElement.blur();
  };

  UI.prototype.updateHud = function (score, time, best) {
    var c = this.hudCache;
    var el = this.el;
    if (score !== c.score) {
      c.score = score;
      el.hudScore.textContent = String(score);
    }
    var t = formatTime(time);
    if (t !== c.time) {
      c.time = t;
      el.hudTime.textContent = t;
    }
    if (best !== c.best) {
      c.best = best;
      el.hudBest.textContent = String(best);
    }
  };

  // 接触直後（爆発演出中）。スコア表示を確定値にそろえる
  UI.prototype.showDying = function (result) {
    this.updateHud(result.score, result.time, result.best);
    this.setState('dying');
  };

  UI.prototype.showGameOver = function (result) {
    var el = this.el;
    el.resultScore.textContent = String(result.score);
    el.resultTime.textContent = formatTime(result.time);
    el.resultBest.textContent = String(result.best);
    el.newRecord.hidden = !result.isNewBest;
    el.hud.hidden = true;
    el.gameOver.hidden = false;
    this.setState('gameover');
  };

  UI.prototype.setResultButtonsEnabled = function (enabled) {
    this.el.retryButton.disabled = !enabled;
    this.el.titleButton.disabled = !enabled;
  };

  DC.UI = UI;
})(typeof window !== 'undefined' ? window : globalThis);
