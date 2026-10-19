/*
 * DODGE CHAOS - 設定値
 * ゲームバランスや見た目の調整はこのファイルの数値を変更する。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});

  DC.CONFIG = {
    // 自己ベストを保存する localStorage のキー
    storageKey: 'dodge-chaos.best-score.v1',

    // 1フレームで進める最大秒数（タブ復帰直後などの時間の飛びを抑える）
    maxDeltaTime: 0.05,
    // 物理更新の最大刻み幅（高速移動時のすり抜け防止）
    maxSubStep: 1 / 120,
    // 描画解像度の上限（高DPI環境での負荷対策）
    maxDevicePixelRatio: 2,

    player: {
      radius: 11, // 見た目の半径
      hitRadius: 7, // 当たり判定の半径（見た目より少し小さくして理不尽さを減らす）
      followRate: 22, // マウスへの追従の速さ（大きいほど速い）
      trailLength: 12
    },

    coil: {
      // 基本半径の候補と出現比率（画面サイズに応じて sizeScale 倍される）
      sizes: [16, 19, 22, 25, 28, 32, 38],
      sizeWeights: [3, 4, 4, 4, 3, 2, 1],
      // 円筒の奥行き方向（半径に対する比率）。正面の円から右上方向へ胴体が伸びる
      depthX: 0.42,
      depthY: -0.36,
      holeRatio: 0.4, // 中央の穴の半径比
      hitboxScale: 0.9, // 当たり判定の半径比

      // 基本速度 = 画面の短辺 × baseSpeedRatio（min〜max の範囲に制限）
      baseSpeedRatio: 0.26,
      minBaseSpeed: 150,
      maxBaseSpeed: 240,
      speedJitter: 0.15, // 個体ごとの速度のばらつき（±15%）
      bigCoilSlowdown: 0.25, // 大きいコイルほど遅くする割合

      aimJitter: 0.2, // プレイヤー方向からのずれ（ラジアン）
      spawnPadding: 10, // 画面外に出現させる余白
      safeSpawnDistance: 230, // プレイヤーにこれより近い位置には出現させない
      minSpawnSeparation: 18, // 既存コイルとの最低間隔
      spawnAttempts: 10, // 出現位置の再抽選回数
      minSpawnGap: 0.12, // 連続出現の最短間隔（秒）
      retryDelay: 0.08, // 出現できなかった場合の再試行までの秒数
      firstSpawnDelay: 0.9, // ゲーム開始から最初の出現までの秒数
      despawnMargin: 80, // 画面外へこれ以上離れたら削除
      maxAge: 30, // 念のための寿命（秒）
      spinMin: 0.6,
      spinMax: 2.0,
      trailTime: 0.16, // 残像の長さ（速度 × 秒）

      // ネオンの差し色（プレイヤーのシアンと区別できる暖色・マゼンタ系）
      palettes: [
        { name: 'magenta', rgb: [255, 43, 214] },
        { name: 'rose', rgb: [255, 70, 120] },
        { name: 'amber', rgb: [255, 150, 50] }
      ],
      // 梱包ラインを流れる「守る側」のコイルの差し色（敵と見分けるため青系）
      allyPalette: { name: 'ally', rgb: [90, 170, 255] }
    },

    // コイル梱包ライン（PACKING LINE モード）
    line: {
      storageKey: 'dodge-chaos.line-best.v1',
      lives: 3, // ラインのコイルがこの回数やられたら終了
      lineY: 0.58, // ラインの高さ（画面の高さに対する位置）
      bandRatio: 0.13, // ラインの幅（画面の高さに対する比率）
      bandMin: 60,
      bandMax: 100,
      productRadiusRatio: 0.4, // ラインのコイルの半径（ラインの幅に対する比率）
      gapRatio: 2.6, // 前のコイルとの最小間隔（半径に対する比率）
      speedRatio: 0.07, // ラインの速さ = 画面の幅 × この値（px/秒）
      speedMin: 60,
      speedMax: 110,
      liftRatio: 1.1, // クレーンで吊り上げる高さ（半径に対する比率）
      interceptRadius: 18, // プレイヤーが敵のコイルを壊せる範囲
      maxProducts: 6,
      firstProductDelay: 0.5,
      firstEnemyDelay: 2.5,
      score: { ship: 100, destroy: 10 },
      // 制限時間（分）。タイトル画面で選び、ブラウザーに保存する
      timeLimitOptions: [1, 2, 3, 4, 5],
      timeLimitDefault: 3,
      settingsKey: 'dodge-chaos.line-settings.v1',
      // 工程（右から左へ流れる順）。u は画面の幅に対する位置
      stations: [
        { key: 'wrap', label: '1周', u: 0.7, workTime: 1.0, rgb: [70, 230, 120] },
        { key: 'weigh', label: '計量', u: 0.55, workTime: 0.7, rgb: [255, 196, 0] },
        { key: 'crane', label: '吊り上げ', u: 0.37, workTime: 1.3, rgb: [210, 216, 230] },
        { key: 'ship', label: '出荷', u: 0.17, workTime: 0, rgb: [255, 50, 70] }
      ],
      weightMin: 8,
      weightMax: 25,
      // 難易度（この間を直線で補間）。enemyInterval: 敵の出現間隔(秒) / enemySpeed: 速度倍率
      //   maxEnemies: 同時に飛んでくる数の上限 / productInterval: ラインにコイルが入る間隔(秒)
      //   pairChance: 2個同時に飛んでくる確率
      keyframes: [
        { t: 0, enemyInterval: 1.8, enemySpeed: 0.75, maxEnemies: 5, productInterval: 7, pairChance: 0.2 },
        { t: 30, enemyInterval: 1.3, enemySpeed: 0.85, maxEnemies: 7, productInterval: 6.2, pairChance: 0.3 },
        { t: 60, enemyInterval: 1.0, enemySpeed: 0.95, maxEnemies: 9, productInterval: 5.4, pairChance: 0.4 },
        { t: 120, enemyInterval: 0.75, enemySpeed: 1.05, maxEnemies: 12, productInterval: 4.6, pairChance: 0.5 },
        { t: 180, enemyInterval: 0.6, enemySpeed: 1.12, maxEnemies: 14, productInterval: 4.0, pairChance: 0.55 },
        { t: 240, enemyInterval: 0.5, enemySpeed: 1.18, maxEnemies: 16, productInterval: 3.6, pairChance: 0.6 },
        { t: 300, enemyInterval: 0.42, enemySpeed: 1.3, maxEnemies: 20, productInterval: 3.4, pairChance: 0.65 }
      ]
    },

    // 時間とともに激しくなる攻撃（assault.js）。GAME START と PACKING LINE で別々に決める
    //   volleyInterval: 一斉攻撃の間隔(秒) / fanCount: 扇形の数 / curtainChance: カーテンの確率
    //   crossChance: はさみうちの確率 / homingChance: ふつうのコイルが追尾になる確率 / homingTurn: 追尾の曲がり(rad/秒)
    assault: {
      dodge: {
        start: 22, // 最初の一斉攻撃（予告の始まり）までの秒数
        warnTime: 1.2, // 予告（画面の端が赤く光る）の秒数
        minInterval: 4,
        fanRadius: 22,
        fanSpeed: 1.0, // 基本の速さに対する倍率
        fanSpread: 0.3, // 扇のとなりどうしの角度（rad）。逃げ道が残る広さ
        curtainRadius: 20,
        curtainSpacing: 26, // カーテンのコイルの間（px）。プレイヤーは通れない
        curtainGap: 170, // カーテンのすき間の幅（px）。ここを抜ける
        curtainSpeed: 0.72,
        homingTime: 1.8, // 追尾するのは、出てからこの秒数だけ
        keyframes: [
          { t: 0, volleyInterval: 16, fanCount: 3, curtainChance: 0, crossChance: 0, homingChance: 0, homingTurn: 0.8 },
          { t: 40, volleyInterval: 14, fanCount: 4, curtainChance: 0.25, crossChance: 0, homingChance: 0.06, homingTurn: 0.9 },
          { t: 90, volleyInterval: 11, fanCount: 5, curtainChance: 0.3, crossChance: 0.15, homingChance: 0.14, homingTurn: 1.1 },
          { t: 180, volleyInterval: 8, fanCount: 6, curtainChance: 0.35, crossChance: 0.3, homingChance: 0.24, homingTurn: 1.3 },
          { t: 300, volleyInterval: 6, fanCount: 7, curtainChance: 0.4, crossChance: 0.4, homingChance: 0.32, homingTurn: 1.5 }
        ]
      },
      line: {
        start: 30,
        warnTime: 1.3,
        minInterval: 5,
        fanRadius: 22,
        fanSpeed: 0.95,
        fanSpread: 0.1, // ラインのコイルを狙うので、扇は狭い
        curtainRadius: 20,
        curtainSpacing: 26,
        curtainGap: 170,
        curtainSpeed: 0.7,
        homingTime: 2.2,
        // カーテンはラインを丸ごと消してしまうので使わない
        keyframes: [
          { t: 0, volleyInterval: 18, fanCount: 3, curtainChance: 0, crossChance: 0, homingChance: 0, homingTurn: 0.7 },
          { t: 60, volleyInterval: 14, fanCount: 3, curtainChance: 0, crossChance: 0.15, homingChance: 0.08, homingTurn: 0.8 },
          { t: 120, volleyInterval: 11, fanCount: 4, curtainChance: 0, crossChance: 0.3, homingChance: 0.16, homingTurn: 0.95 },
          { t: 240, volleyInterval: 8, fanCount: 5, curtainChance: 0, crossChance: 0.4, homingChance: 0.26, homingTurn: 1.1 },
          { t: 300, volleyInterval: 7, fanCount: 5, curtainChance: 0, crossChance: 0.45, homingChance: 0.3, homingTurn: 1.2 }
        ]
      }
    },

    // 電流イライラ棒（SHOCK MAZE モード）
    //   通路の中を START から GOAL まで進む。壁（通路の縁）に触れるか、外から飛んでくる
    //   コイルに当たると「ビリッ」となり、最後に通ったチェックポイントからやり直す。
    //   制限時間は梱包ラインと共通の設定（1〜5分）を使う
    maze: {
      storageKey: 'dodge-chaos.maze-best.v1',
      lives: 3,
      // 通路を置く範囲（画面の端からの余白。上は HUD の分を空ける）
      marginTop: 92,
      marginSide: 26,
      marginBottom: 26,
      // 通路の幅 = 範囲の短辺 × コースごとの width（minWidth〜コースごとの maxWidth に制限）
      minWidth: 28,
      maxWidth: 72,
      // 隣り合う通路の間には、通路の幅の (1/gapRatio - 1) 倍以上の壁を残す
      gapRatio: 0.62,
      // プレイヤーの最高速度（px/秒）。速く動かしすぎて壁を飛び越えないように
      playerMaxSpeed: 1100,
      sampleStep: 3, // 壁との判定を取る間隔（px）。この細かさで移動の途中も確かめる
      rearmDelay: 0.5, // ビリッとなってから、もう一度通電できるまでの秒数
      firstCoilDelay: 1.6, // 通電してから最初のコイルが飛んでくるまでの秒数
      score: { percent: 10, clear: 500, timeBonus: 10, lifeBonus: 300 },
      // 難易度（この間を直線で補間）。coilInterval: 出現間隔(秒) / coilSpeed: 速度倍率
      //   maxCoils: 同時に飛んでくる数の上限 / pairChance: 2個同時に飛んでくる確率
      keyframes: [
        { t: 0, coilInterval: 2.6, coilSpeed: 0.62, maxCoils: 4, pairChance: 0.12 },
        { t: 60, coilInterval: 2.0, coilSpeed: 0.7, maxCoils: 6, pairChance: 0.22 },
        { t: 120, coilInterval: 1.6, coilSpeed: 0.78, maxCoils: 8, pairChance: 0.32 },
        { t: 180, coilInterval: 1.3, coilSpeed: 0.85, maxCoils: 10, pairChance: 0.4 },
        { t: 300, coilInterval: 1.05, coilSpeed: 0.92, maxCoils: 12, pairChance: 0.48 }
      ],
      // 先のコースほど、コイルの出現間隔を短く・速くする割合（1コースごと）
      courseStep: { interval: 0.12, speed: 0.08 },
      // コース。points は範囲に対する位置（0〜1）。縦長の画面では縦横を入れ替えて置く
      //   checkpoints: 通路の長さに対する位置（0〜1）
      courses: [
        {
          name: 'COURSE 1',
          width: 0.1,
          maxWidth: 72,
          checkpoints: [0.34, 0.67],
          points: [[0, 0.75], [0.25, 0.75], [0.25, 0.25], [0.5, 0.25], [0.5, 0.75], [0.75, 0.75], [0.75, 0.25], [1, 0.25]]
        },
        {
          name: 'COURSE 2',
          width: 0.078,
          maxWidth: 58,
          checkpoints: [0.33, 0.66],
          points: [[0, 0.1], [0.3, 0.1], [0.15, 0.45], [0.45, 0.45], [0.3, 0.9], [0.6, 0.9], [0.7, 0.2], [0.85, 0.2], [0.85, 0.85], [1, 0.85]]
        },
        {
          name: 'COURSE 3',
          width: 0.06,
          maxWidth: 46,
          checkpoints: [0.25, 0.5, 0.75],
          points: [[0, 0.05], [1, 0.05], [1, 0.95], [0, 0.95], [0, 0.3], [0.8, 0.3], [0.8, 0.7], [0.22, 0.7], [0.22, 0.5], [0.62, 0.5]]
        }
      ],
      colors: {
        wire: [255, 214, 60], // 通電している縁（電流の黄色）
        idle: [110, 130, 170], // 通電していない縁
        start: [70, 230, 120],
        check: [255, 196, 0],
        goal: [255, 50, 70]
      }
    },

    // フォークリフト運搬（FORKLIFT モード）
    //   フォークリフトはカーソルへ向かって走る。カーソルが遠いほど速い（マウスで誘導する）。
    //   置き場のコイルを差して持ち上げ、光っている出荷口へ運ぶ。運んでいる間は
    //   速すぎると荷崩れ、遅すぎると納期遅れ。どちらもメーターが満タンでミス。
    //   距離・速さは基準の画面（短辺 720px）での値で、画面の大きさに合わせて伸縮する
    forklift: {
      storageKey: 'dodge-chaos.fork-best.v1',
      lives: 3,
      marginTop: 92,
      marginSide: 20,
      marginBottom: 20,
      scaleMin: 0.7,
      scaleMax: 1.3,
      // 車体
      bodyLength: 64,
      bodyWidth: 40,
      forkLength: 26,
      hitRadius: 24, // 壁・柱との当たり判定（車体の中心から）
      // 走り方
      maxSpeed: 330, // 車体の最高速度（px/秒）
      // 目標の速さ = (フォークの先からカーソルまでの距離 - deadZone) × followGain
      // （フォークの先がカーソルを追いかける。コイルや出荷口にカーソルを置けば、近づくほど遅くなる）
      followGain: 2.4,
      deadZone: 8, // フォークの先とカーソルがこれより近いと止まる
      accel: 260, // 加速（px/秒²）
      brake: 520, // 減速（px/秒²）
      turnSlow: 3.2, // 遅いときの旋回の速さ（rad/秒）
      turnFast: 1.5, // 最高速度のときの旋回の速さ
      // 荷役
      pickupSpeed: 70, // これより遅くないと差せない（速いとコイルにぶつかる）
      pickupAngle: 0.6, // 差すときの向きのずれの許容（rad）
      pickupReach: 16, // フォークの先とコイルの中心の距離の許容
      dockSpeed: 70, // これより遅くないと出荷口に置けない
      handleTime: 0.7, // 持ち上げ・下ろしにかかる秒数
      // ぶつかった速さ（壁へ向かう分）で事故の区分を決める（下の accidents）
      bumpSpeed: 60, // これより速いと 課内処理
      minorImpact: 140, // これより速いと 微小災害
      crashImpact: 220, // これより速いと、運搬中は 運搬事故（コイル落下）、空荷は 重大ヒヤリ
      nearMissWobble: 0.8, // 荷崩れメーターがここを超えたら 重大ヒヤリ（落ちる寸前）
      // 事故の区分（軽い順）。penalty: 減点 / wobble: 運搬中に増える荷崩れメーター
      accidents: {
        internal: { label: '課内処理', penalty: 10, wobble: 0.1, rgb: [150, 190, 255] },
        minor: { label: '微小災害', penalty: 50, wobble: 0.35, rgb: [255, 214, 60] },
        nearMiss: { label: '重大ヒヤリ', penalty: 100, wobble: 0, rgb: [255, 154, 46] },
        accident: { label: '運搬事故', penalty: 200, wobble: 0, rgb: [255, 70, 90] }
      },
      // 運んでいる間の適正速度（軽いコイル〜重いコイル。重いほど遅く、幅も狭い）
      weightMin: 8,
      weightMax: 25,
      bandLight: { min: 130, max: 240 },
      bandHeavy: { min: 100, max: 175 },
      bandNarrowPerDelivery: 0.04, // 出荷するたびに幅を狭める割合
      bandNarrowMin: 0.6, // 幅はここまでしか狭めない
      // メーター（0〜1。満タンでミス）
      wobbleRate: 1.6, // 速すぎるとき: 超過の割合 × この値 / 秒
      wobbleDecay: 0.25,
      slowRate: 1 / 3, // 遅すぎるとき: 3秒で満タン
      slowDecay: 0.4,
      slowGrace: 1.4, // 持ち上げた直後は、加速する間の猶予（秒）
      zoneRadius: 130, // 置き場の前・出荷口の前は、ゆっくりでよい範囲
      score: { delivery: 100, green: 100 },
      // 床の配置（床の範囲に対する位置 0〜1）
      yard: { x: 0, y: 0, w: 0.16, h: 1 },
      coilSlots: [[0.07, 0.2], [0.07, 0.5], [0.07, 0.8]],
      docks: [[0.93, 0.13], [0.93, 0.5], [0.93, 0.84]],
      dockSize: [0.1, 0.17],
      racks: [
        { x: 0.3, y: 0, w: 0.05, h: 0.32 },
        { x: 0.3, y: 0.62, w: 0.05, h: 0.38 },
        { x: 0.64, y: 0.44, w: 0.05, h: 0.26 }
      ],
      pillars: [[0.48, 0.82]],
      // 狭所エリア（障害物が多い）。奥の高得点の出荷口は、どのコイルでも受け付け、得点が specialMultiplier 倍。
      // エリアの中は、ぶつからないようにゆっくり走ってよい（納期メーターは増えない）
      hazard: { x: 0.5, y: 0, w: 0.5, h: 0.3 },
      specialDock: 0, // docks の何番目が高得点の出荷口か
      specialMultiplier: 2.5,
      // エリアの中の荷の山（交互に上下から張り出して、すり抜ける道を作る）と、エリアの下の柵
      stacks: [
        { x: 0.55, y: 0, w: 0.035, h: 0.17 },
        { x: 0.67, y: 0.13, w: 0.035, h: 0.17 },
        { x: 0.79, y: 0, w: 0.035, h: 0.17 }
      ],
      fences: [{ x: 0.5, y: 0.3, w: 0.5, h: 0.015 }],
      pillarRadius: 18,
      colors: {
        body: [255, 154, 46],
        green: [70, 230, 120],
        fast: [255, 70, 90],
        slow: [90, 170, 255],
        dock: [255, 214, 60],
        special: [255, 43, 214], // 高得点の出荷口と狭所エリア
        rack: [120, 140, 190]
      }
    },

    // 難易度の推移（この間は線形補間するため急激な変化は起きない）
    //   interval: 出現間隔(秒) / speed: 速度倍率 / maxCoils: 同時出現数の上限 / scoreRate: 毎秒の加点
    difficulty: {
      phaseStarts: [0, 15, 30, 60],
      keyframes: [
        { t: 0, interval: 1.15, speed: 1.0, maxCoils: 8, scoreRate: 10 },
        { t: 15, interval: 1.0, speed: 1.0, maxCoils: 12, scoreRate: 12 },
        { t: 30, interval: 0.8, speed: 1.0, maxCoils: 16, scoreRate: 15 },
        { t: 60, interval: 0.58, speed: 1.25, maxCoils: 24, scoreRate: 20 },
        { t: 120, interval: 0.46, speed: 1.42, maxCoils: 30, scoreRate: 26 },
        { t: 180, interval: 0.4, speed: 1.52, maxCoils: 34, scoreRate: 30 },
        { t: 240, interval: 0.36, speed: 1.6, maxCoils: 36, scoreRate: 32 },
        { t: 300, interval: 0.32, speed: 1.72, maxCoils: 40, scoreRate: 36 },
        { t: 360, interval: 0.29, speed: 1.82, maxCoils: 44, scoreRate: 40 }
      ],
      // どれだけ時間が経ってもこれ以上は難しくしない（一斉攻撃の分も含めた、画面に出ている数の上限）
      absoluteMaxCoils: 56
    },

    // 画面サイズによる補正（基準は 1280×720）
    screen: {
      referenceArea: 1280 * 720,
      minAreaFactor: 0.6,
      maxAreaFactor: 1.8,
      sizeReference: 800,
      sizeScaleMin: 0.8,
      sizeScaleMax: 1.25
    },

    gameOver: {
      revealDelay: 0.9, // 爆発演出の後、結果画面を出すまでの秒数
      buttonLock: 0.45, // 結果画面表示直後の誤クリック防止時間
      shakeTime: 0.45,
      shakeStrength: 10,
      particleCount: 70
    },

    colors: {
      cyan: [34, 243, 255],
      blue: [58, 123, 255],
      magenta: [255, 43, 214]
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
