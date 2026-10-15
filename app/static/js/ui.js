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
      titleLineBest: $('title-line-best'),
      titleLineLimit: $('title-line-limit'),
      hudLeft: $('hud-left'),
      resultLimit: $('result-limit'),
      hudShipped: $('hud-shipped'),
      hudLives: $('hud-lives'),
      resultShipped: $('result-shipped'),
      gameOverTitle: $('gameover-title'),
      lineHint: $('line-hint'),
      lineButton: $('line-button'),
      hudScore: $('hud-score'),
      hudTime: $('hud-time'),
      hudBest: $('hud-best'),
      resultScore: $('result-score'),
      resultTime: $('result-time'),
      resultBest: $('result-best'),
      newRecord: $('new-record'),
      startButton: $('start-button'),
      retryButton: $('retry-button'),
      pause: $('pause-screen'),
      pauseButton: $('pause-button'),
      resumeButton: $('resume-button'),
      finishButton: $('finish-button'),
      titleButton: $('title-button')
    };
    this.hudCache = { score: -1, time: '', best: -1, shipped: -1, lives: -1, left: '' };
    this.hintVisible = false;
  }

  // 残り時間の表示（m:ss）
  function formatLeft(seconds) {
    var s = Math.max(0, Math.ceil(seconds));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  UI.formatLeft = formatLeft;

  UI.formatTime = formatTime;

  UI.prototype.bind = function (handlers) {
    var el = this.el;
    el.startButton.addEventListener('click', function () {
      handlers.onStart('dodge');
    });
    var limitButtons = this.doc.querySelectorAll('.limit-btn');
    for (var i = 0; i < limitButtons.length; i++) {
      limitButtons[i].addEventListener('click', function (e) {
        if (handlers.onLimit) handlers.onLimit(Number(e.currentTarget.getAttribute('data-minutes')));
      });
    }
    if (el.lineButton) {
      el.lineButton.addEventListener('click', function () {
        handlers.onStart('line');
      });
    }
    if (el.pauseButton) {
      el.pauseButton.addEventListener('click', function () {
        handlers.onPause();
      });
      el.resumeButton.addEventListener('click', function () {
        handlers.onResume();
      });
      el.finishButton.addEventListener('click', function () {
        handlers.onFinish();
      });
    }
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

  UI.prototype.setMode = function (mode) {
    this.body.setAttribute('data-mode', mode === 'line' ? 'line' : 'dodge');
  };

  // 選んでいる制限時間と、その制限時間での自己ベストを表示する
  UI.prototype.showLineLimit = function (minutes, best) {
    var buttons = this.doc.querySelectorAll('.limit-btn');
    for (var i = 0; i < buttons.length; i++) {
      var on = Number(buttons[i].getAttribute('data-minutes')) === minutes;
      buttons[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (this.el.titleLineLimit) this.el.titleLineLimit.textContent = minutes + '分';
    if (this.el.titleLineBest && best !== undefined) this.el.titleLineBest.textContent = String(best);
  };

  UI.prototype.showTitle = function (best, lineBest) {
    this.el.titleBest.textContent = String(best);
    if (this.el.titleLineBest) this.el.titleLineBest.textContent = String(lineBest || 0);
    this.setLineHint(false);
    this.el.title.hidden = false;
    this.el.gameOver.hidden = true;
    this.el.hud.hidden = true;
    this.setState('title');
  };

  UI.prototype.showPlaying = function (mode) {
    this.setMode(mode);
    this.el.title.hidden = true;
    this.el.gameOver.hidden = true;
    this.el.hud.hidden = false;
    this.hudCache = { score: -1, time: '', best: -1, shipped: -1, lives: -1, left: '' };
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
  // ラインモードの表示（得点・出荷数・ラインの残り）
  UI.prototype.updateLineHud = function (score, shipped, lives, best, remaining) {
    var c = this.hudCache;
    var el = this.el;
    if (remaining !== undefined && el.hudLeft) {
      var left = formatLeft(remaining);
      if (left !== c.left) {
        c.left = left;
        el.hudLeft.textContent = left;
        // 残り10秒で赤く知らせる
        el.hudLeft.classList.toggle('hud-value--hurry', remaining <= 10);
      }
    }
    if (score !== c.score) {
      c.score = score;
      el.hudScore.textContent = String(score);
    }
    if (shipped !== c.shipped) {
      c.shipped = shipped;
      el.hudShipped.textContent = String(shipped);
    }
    if (lives !== c.lives) {
      c.lives = lives;
      var total = (root.DodgeChaos.CONFIG.line || {}).lives || 3;
      el.hudLives.textContent = '';
      for (var i = 0; i < total; i++) {
        var dot = this.doc.createElement('i');
        dot.className = 'hud-life' + (i < lives ? '' : ' hud-life--lost');
        el.hudLives.appendChild(dot);
      }
      el.hudLives.setAttribute('aria-label', '残り ' + lives);
    }
    if (best !== c.best) {
      c.best = best;
      el.hudBest.textContent = String(best);
    }
  };

  UI.prototype.showPause = function () {
    if (!this.el.pause) return;
    this.el.pause.hidden = false;
    this.setState('paused');
    if (this.el.resumeButton.focus) this.el.resumeButton.focus();
  };

  UI.prototype.hidePause = function () {
    if (!this.el.pause) return;
    this.el.pause.hidden = true;
    this.setState('playing');
    if (this.doc.activeElement && this.doc.activeElement.blur) this.doc.activeElement.blur();
  };

  UI.prototype.setLineHint = function (visible) {
    if (!this.el.lineHint || visible === this.hintVisible) return;
    this.hintVisible = visible;
    this.el.lineHint.hidden = !visible;
  };

  UI.prototype.showDying = function (result) {
    if (result.mode === 'line') this.updateLineHud(result.score, result.shipped, 0, result.best, 0);
    else this.updateHud(result.score, result.time, result.best);
    this.setLineHint(false);
    this.setState('dying');
  };

  UI.prototype.showGameOver = function (result) {
    var el = this.el;
    el.resultScore.textContent = String(result.score);
    el.resultTime.textContent = formatTime(result.time);
    if (el.resultShipped) el.resultShipped.textContent = String(result.shipped || 0);
    if (el.resultLimit) el.resultLimit.textContent = (result.timeLimit || 0) + '分';
    if (el.gameOverTitle) {
      el.gameOverTitle.textContent =
        result.reason === 'quit' ? 'FINISH' : result.reason === 'timeup' ? 'TIME UP' : result.mode === 'line' ? 'LINE STOP' : 'GAME OVER';
    }
    if (el.pause) el.pause.hidden = true;
    this.setLineHint(false);
    this.setMode(result.mode);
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
