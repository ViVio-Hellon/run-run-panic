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
      titleMazeBest: $('title-maze-best'),
      titleMazeLimit: $('title-maze-limit'),
      mazeButton: $('maze-button'),
      forkButton: $('fork-button'),
      titleForkBest: $('title-fork-best'),
      titleForkLimit: $('title-fork-limit'),
      hudDelivered: $('hud-delivered'),
      hudForkLeft: $('hud-fork-left'),
      hudForkLives: $('hud-fork-lives'),
      resultDelivered: $('result-delivered'),
      resultAccidents: $('result-accidents'),
      hudCourse: $('hud-course'),
      hudProgress: $('hud-progress'),
      hudMazeLeft: $('hud-maze-left'),
      hudMazeLives: $('hud-maze-lives'),
      resultCourse: $('result-course'),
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
    this.hudCache = emptyHudCache();
    this.hintVisible = false;
  }

  function emptyHudCache() {
    return { score: -1, time: '', best: -1, shipped: -1, lives: -1, left: '', course: '', progress: -1, delivered: -1 };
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
    if (el.mazeButton) {
      el.mazeButton.addEventListener('click', function () {
        handlers.onStart('maze');
      });
    }
    if (el.forkButton) {
      el.forkButton.addEventListener('click', function () {
        handlers.onStart('fork');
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
    this.body.setAttribute('data-mode', mode === 'line' || mode === 'maze' || mode === 'fork' ? mode : 'dodge');
  };

  // 選んでいる制限時間と、その制限時間での自己ベスト（梱包ライン・イライラ棒）を表示する
  UI.prototype.showLineLimit = function (minutes, best, mazeBest, forkBest) {
    var buttons = this.doc.querySelectorAll('.limit-btn');
    for (var i = 0; i < buttons.length; i++) {
      var on = Number(buttons[i].getAttribute('data-minutes')) === minutes;
      buttons[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (this.el.titleLineLimit) this.el.titleLineLimit.textContent = minutes + '分';
    if (this.el.titleLineBest && best !== undefined) this.el.titleLineBest.textContent = String(best);
    if (this.el.titleMazeLimit) this.el.titleMazeLimit.textContent = minutes + '分';
    if (this.el.titleMazeBest && mazeBest !== undefined) this.el.titleMazeBest.textContent = String(mazeBest);
    if (this.el.titleForkLimit) this.el.titleForkLimit.textContent = minutes + '分';
    if (this.el.titleForkBest && forkBest !== undefined) this.el.titleForkBest.textContent = String(forkBest);
  };

  UI.prototype.showTitle = function (best, lineBest, mazeBest, forkBest) {
    this.el.titleBest.textContent = String(best);
    if (this.el.titleLineBest) this.el.titleLineBest.textContent = String(lineBest || 0);
    if (this.el.titleMazeBest) this.el.titleMazeBest.textContent = String(mazeBest || 0);
    if (this.el.titleForkBest) this.el.titleForkBest.textContent = String(forkBest || 0);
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
    this.hudCache = emptyHudCache();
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
      this.renderLives(el.hudLives, lives, (root.DodgeChaos.CONFIG.line || {}).lives || 3);
    }
    if (best !== c.best) {
      c.best = best;
      el.hudBest.textContent = String(best);
    }
  };

  // 残りの回数を丸で表示する
  UI.prototype.renderLives = function (box, lives, total) {
    if (!box) return;
    box.textContent = '';
    for (var i = 0; i < total; i++) {
      var dot = this.doc.createElement('i');
      dot.className = 'hud-life' + (i < lives ? '' : ' hud-life--lost');
      box.appendChild(dot);
    }
    box.setAttribute('aria-label', '残り ' + lives);
  };

  // イライラ棒の表示。s: { score, course, courses, progress(%), lives, best, remaining }
  UI.prototype.updateMazeHud = function (s) {
    var c = this.hudCache;
    var el = this.el;
    var left = formatLeft(s.remaining);
    if (left !== c.left && el.hudMazeLeft) {
      c.left = left;
      el.hudMazeLeft.textContent = left;
      el.hudMazeLeft.classList.toggle('hud-value--hurry', s.remaining <= 10);
    }
    if (s.score !== c.score) {
      c.score = s.score;
      el.hudScore.textContent = String(s.score);
    }
    var course = s.course + '/' + s.courses;
    if (course !== c.course && el.hudCourse) {
      c.course = course;
      el.hudCourse.textContent = course;
    }
    if (s.progress !== c.progress && el.hudProgress) {
      c.progress = s.progress;
      el.hudProgress.textContent = s.progress + '%';
    }
    if (s.lives !== c.lives) {
      c.lives = s.lives;
      this.renderLives(el.hudMazeLives, s.lives, (root.DodgeChaos.CONFIG.maze || {}).lives || 3);
    }
    if (s.best !== c.best) {
      c.best = s.best;
      el.hudBest.textContent = String(s.best);
    }
  };

  // フォークリフトの表示。s: { score, delivered, lives, best, remaining }
  UI.prototype.updateForkHud = function (s) {
    var c = this.hudCache;
    var el = this.el;
    var left = formatLeft(s.remaining);
    if (left !== c.left && el.hudForkLeft) {
      c.left = left;
      el.hudForkLeft.textContent = left;
      el.hudForkLeft.classList.toggle('hud-value--hurry', s.remaining <= 10);
    }
    if (s.score !== c.score) {
      c.score = s.score;
      el.hudScore.textContent = String(s.score);
    }
    if (s.delivered !== c.delivered && el.hudDelivered) {
      c.delivered = s.delivered;
      el.hudDelivered.textContent = String(s.delivered);
    }
    if (s.lives !== c.lives) {
      c.lives = s.lives;
      this.renderLives(el.hudForkLives, s.lives, (root.DodgeChaos.CONFIG.forklift || {}).lives || 3);
    }
    if (s.best !== c.best) {
      c.best = s.best;
      el.hudBest.textContent = String(s.best);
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
    else if (result.mode === 'maze') {
      this.updateMazeHud({
        score: result.score,
        course: Math.min(result.cleared + 1, result.courses),
        courses: result.courses,
        progress: this.hudCache.progress < 0 ? 0 : this.hudCache.progress,
        lives: 0,
        best: result.best,
        remaining: Math.max(0, result.timeLimit * 60 - result.time)
      });
    } else if (result.mode === 'fork') {
      this.updateForkHud({
        score: result.score,
        delivered: result.delivered,
        lives: 0,
        best: result.best,
        remaining: Math.max(0, result.timeLimit * 60 - result.time)
      });
    } else this.updateHud(result.score, result.time, result.best);
    this.setLineHint(false);
    this.setState('dying');
  };

  UI.prototype.showGameOver = function (result) {
    var el = this.el;
    el.resultScore.textContent = String(result.score);
    el.resultTime.textContent = formatTime(result.time);
    if (el.resultShipped) el.resultShipped.textContent = String(result.shipped || 0);
    if (el.resultLimit) el.resultLimit.textContent = (result.timeLimit || 0) + '分';
    if (el.resultDelivered) el.resultDelivered.textContent = String(result.delivered || 0);
    if (el.resultAccidents && result.accidents) {
      var cells = el.resultAccidents.querySelectorAll('b[data-kind]');
      for (var i = 0; i < cells.length; i++) {
        var n = result.accidents[cells[i].getAttribute('data-kind')] || 0;
        cells[i].textContent = String(n);
        cells[i].parentNode.classList.toggle('acc--zero', n === 0);
      }
    }
    if (el.resultCourse) el.resultCourse.textContent = (result.cleared || 0) + '/' + (result.courses || 0);
    if (el.gameOverTitle) el.gameOverTitle.textContent = UI.resultTitle(result);
    if (el.pause) el.pause.hidden = true;
    this.setLineHint(false);
    this.setMode(result.mode);
    el.resultBest.textContent = String(result.best);
    el.newRecord.hidden = !result.isNewBest;
    el.hud.hidden = true;
    el.gameOver.hidden = false;
    this.setState('gameover');
  };

  // 結果画面の見出し
  UI.resultTitle = function (result) {
    if (result.reason === 'quit') return 'FINISH';
    if (result.reason === 'timeup') return 'TIME UP';
    if (result.reason === 'clear') return 'ALL CLEAR';
    return result.mode === 'line' ? 'LINE STOP' : 'GAME OVER';
  };

  UI.prototype.setResultButtonsEnabled = function (enabled) {
    this.el.retryButton.disabled = !enabled;
    this.el.titleButton.disabled = !enabled;
  };

  DC.UI = UI;
})(typeof window !== 'undefined' ? window : globalThis);
