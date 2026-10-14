/*
 * DODGE CHAOS - 金属コイルの描画
 *
 * 鋼板コイルのような「中央に穴のある円筒」を Canvas 2D で立体風に描く。
 *   - 正面（巻き取られた鋼板の端面）: 同心円状の巻き目と金属のヘアライン反射
 *   - 胴体（円筒の外周）: 正面から右上へ伸びる側面。軸に沿った陰影で丸みを表現
 *   - 中央の穴: 内壁の陰影と、奥の開口部から漏れるネオン光
 *
 * 毎フレーム細かく描くと重いので、サイズと差し色ごとに静止部分（発光・胴体・端面・穴）を
 * 1枚のスプライトに事前描画してキャッシュし、描画時は drawImage 1回で済ませる。
 * 回転して見えるのは細い結束バンドだけで、これは毎フレーム小さな図形として描く
 * （GPU が使えないソフトウェア描画の環境でも軽く動くようにするため）。
 * 光の当たり方は固定（左上からの照明）。
 */
(function (root) {
  'use strict';

  var DC = (root.DodgeChaos = root.DodgeChaos || {});
  var U = DC.utils;
  var TAU = Math.PI * 2;
  var MAX_CACHE = 48;
  var STRAP_COUNT = 3;
  var STRAP_FILL = 'rgba(26,36,58,0.94)';
  var STRAP_EDGE = 'rgba(170,198,245,0.5)';
  var BUCKLE_FILL = '#a7b2c6';

  function makeCanvas(w, h) {
    var c = root.document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
  }

  function CoilRenderer(config) {
    this.config = config || DC.CONFIG;
    this.dpr = 1;
    this.cache = new Map();
  }

  CoilRenderer.prototype.setPixelRatio = function (dpr) {
    if (dpr === this.dpr) return;
    this.dpr = dpr;
    this.cache.clear();
  };

  // 差し色。数字は敵のコイル（config.coil.palettes）、'ally' は梱包ラインを流れる守る側のコイル
  CoilRenderer.prototype.paletteRgb = function (paletteIndex) {
    var cfg = this.config.coil;
    if (paletteIndex === 'ally') return cfg.allyPalette.rgb;
    return (cfg.palettes[paletteIndex] || cfg.palettes[0]).rgb;
  };

  CoilRenderer.prototype.getSprite = function (r, paletteIndex) {
    var key = r + '|' + paletteIndex;
    var sprite = this.cache.get(key);
    if (sprite) {
      // LRU: 使ったものを末尾へ
      this.cache.delete(key);
      this.cache.set(key, sprite);
      return sprite;
    }
    sprite = this.buildSprite(r, paletteIndex);
    this.cache.set(key, sprite);
    if (this.cache.size > MAX_CACHE) {
      this.cache.delete(this.cache.keys().next().value);
    }
    return sprite;
  };

  CoilRenderer.prototype.buildSprite = function (r, paletteIndex) {
    var cfg = this.config.coil;
    var accent = this.paletteRgb(paletteIndex);
    var dpr = this.dpr;
    var hole = r * cfg.holeRatio;
    var dx = r * cfg.depthX;
    var dy = r * cfg.depthY;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var ux = dx / len;
    var uy = dy / len;
    // 軸に垂直な方向（右下向き）。-n 側が光の当たる左上
    var nx = -uy;
    var ny = ux;
    var an = Math.atan2(ny, nx);
    // 下地の発光（胴体の中ほどを中心に広がる）
    var glowX = dx * 0.5;
    var glowY = dy * 0.5;
    var glowR = r * 1.55;
    var pad = 9;

    var minX = Math.min(-r, dx - r, glowX - glowR) - pad;
    var maxX = Math.max(r, dx + r, glowX + glowR) + pad;
    var minY = Math.min(-r, dy - r, glowY - glowR) - pad;
    var maxY = Math.max(r, dy + r, glowY + glowR) + pad;
    var w = maxX - minX;
    var h = maxY - minY;
    var ox = -minX;
    var oy = -minY;

    // 正面の円＋胴体＋奥の円をつないだ外形
    function silhouette(ctx) {
      ctx.beginPath();
      ctx.arc(0, 0, r, an, an + Math.PI, false);
      ctx.arc(dx, dy, r, an + Math.PI, an + TAU, false);
      ctx.closePath();
    }

    function annulus(ctx) {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU, false);
      ctx.arc(0, 0, hole, 0, TAU, true);
    }

    var canvas = makeCanvas(w * dpr, h * dpr);
    var b = canvas.getContext('2d');
    b.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);

    // ---- 下地のネオン発光 ----------------------------------------------
    var glow = b.createRadialGradient(glowX, glowY, 0, glowX, glowY, glowR);
    glow.addColorStop(0, U.rgba(accent, 0.3));
    glow.addColorStop(0.5, U.rgba(accent, 0.12));
    glow.addColorStop(1, U.rgba(accent, 0));
    b.fillStyle = glow;
    b.fillRect(glowX - glowR, glowY - glowR, glowR * 2, glowR * 2);

    // ---- 胴体（円筒の外周） --------------------------------------------
    silhouette(b);
    var body = b.createLinearGradient(-nx * r, -ny * r, nx * r, ny * r);
    body.addColorStop(0, '#8e99ac');
    body.addColorStop(0.08, '#e8eef8');
    body.addColorStop(0.2, '#b0bacb');
    body.addColorStop(0.42, '#6c768a');
    body.addColorStop(0.66, '#434b5d');
    body.addColorStop(0.86, '#272d3a');
    body.addColorStop(1, '#1c202b');
    b.fillStyle = body;
    b.fill();

    // 胴体の軸方向のハイライトと鋼板の継ぎ目
    b.save();
    silhouette(b);
    b.clip();
    b.lineCap = 'round';
    var streaks = [
      { o: -0.7, w: 0.07, c: 'rgba(255,255,255,0.55)' },
      { o: -0.3, w: 0.03, c: 'rgba(20,24,34,0.35)' },
      { o: 0.15, w: 0.025, c: 'rgba(255,255,255,0.12)' },
      { o: 0.55, w: 0.03, c: 'rgba(10,12,18,0.4)' }
    ];
    for (var s = 0; s < streaks.length; s++) {
      var st = streaks[s];
      b.strokeStyle = st.c;
      b.lineWidth = Math.max(0.6, r * st.w);
      b.beginPath();
      b.moveTo(nx * r * st.o, ny * r * st.o);
      b.lineTo(nx * r * st.o + dx * 1.2, ny * r * st.o + dy * 1.2);
      b.stroke();
    }
    // 奥側の縁の影
    b.strokeStyle = 'rgba(8,10,16,0.5)';
    b.lineWidth = Math.max(1, r * 0.06);
    b.beginPath();
    b.arc(dx, dy, r, an + Math.PI, an + TAU, false);
    b.stroke();
    b.restore();

    // ---- 正面（鋼板の端面） --------------------------------------------
    // 同心円状に研磨された金属の反射を円錐グラデーションで表現
    annulus(b);
    var face;
    if (typeof b.createConicGradient === 'function') {
      face = b.createConicGradient(0, 0, 0);
      face.addColorStop(0, '#7b869a');
      face.addColorStop(0.125, '#c3ccda');
      face.addColorStop(0.25, '#78839a');
      face.addColorStop(0.375, '#4b5467');
      face.addColorStop(0.5, '#7e899c');
      face.addColorStop(0.58, '#b9c3d2');
      face.addColorStop(0.625, '#eef3fb');
      face.addColorStop(0.67, '#b9c3d2');
      face.addColorStop(0.75, '#8590a3');
      face.addColorStop(0.875, '#4a5365');
      face.addColorStop(1, '#7b869a');
    } else {
      face = b.createLinearGradient(-r, -r, r, r);
      face.addColorStop(0, '#e6ecf6');
      face.addColorStop(0.5, '#7b869a');
      face.addColorStop(1, '#3f4758');
    }
    b.fillStyle = face;
    b.fill('evenodd');

    // 端面の奥行き感（穴の近くと外周をやや暗く）
    annulus(b);
    var shade = b.createRadialGradient(0, 0, hole, 0, 0, r);
    shade.addColorStop(0, 'rgba(8,10,18,0.5)');
    shade.addColorStop(0.22, 'rgba(8,10,18,0.08)');
    shade.addColorStop(0.8, 'rgba(8,10,18,0)');
    shade.addColorStop(1, 'rgba(8,10,18,0.38)');
    b.fillStyle = shade;
    b.fill('evenodd');

    // 鋼板の巻き目（渦巻き）と板厚のムラ
    b.save();
    annulus(b);
    b.clip('evenodd');
    var turns = Math.max(5, Math.min(14, Math.round((r - hole) / 2.4)));
    var total = turns * 40;
    var spiral = function (offset, style, width) {
      b.beginPath();
      for (var i = 0; i <= total; i++) {
        var f = i / total;
        var th = f * turns * TAU;
        var rad = hole + 0.8 + (r - hole - 1.6) * f + offset;
        if (i === 0) b.moveTo(Math.cos(th) * rad, Math.sin(th) * rad);
        else b.lineTo(Math.cos(th) * rad, Math.sin(th) * rad);
      }
      b.strokeStyle = style;
      b.lineWidth = width;
      b.stroke();
    };
    spiral(0, 'rgba(14,18,28,0.34)', 0.8);
    spiral(0.7, 'rgba(255,255,255,0.13)', 0.6);

    // サイズごとに決まった模様になるよう固定シードの乱数を使う
    var rng = U.createRng(r * 7919 + (typeof paletteIndex === 'number' ? paletteIndex : 7) * 104729);
    for (var ring = 0; ring < 4; ring++) {
      b.strokeStyle = 'rgba(255,255,255,' + (0.08 + rng() * 0.1).toFixed(3) + ')';
      b.lineWidth = 0.6 + rng() * 0.8;
      b.beginPath();
      b.arc(0, 0, U.lerp(hole + 2, r - 2, rng()), 0, TAU);
      b.stroke();
    }
    // 鋼板の巻き終わり（外周の段差）
    var seam = rng() * TAU;
    b.strokeStyle = 'rgba(10,12,20,0.6)';
    b.lineWidth = 1.2;
    b.beginPath();
    b.moveTo(Math.cos(seam) * (r - 3.2), Math.sin(seam) * (r - 3.2));
    b.lineTo(Math.cos(seam) * r, Math.sin(seam) * r);
    b.stroke();

    // 正面左上の柔らかい反射
    var spec = b.createRadialGradient(-r * 0.45, -r * 0.45, 0, -r * 0.45, -r * 0.45, r * 0.8);
    spec.addColorStop(0, 'rgba(255,255,255,0.3)');
    spec.addColorStop(1, 'rgba(255,255,255,0)');
    b.fillStyle = spec;
    b.fillRect(-r, -r, r * 2, r * 2);
    b.restore();

    // ---- 中央の穴：内壁（手前の縁から奥へ暗くなる）＋奥の開口部 --------------
    b.save();
    b.beginPath();
    b.arc(0, 0, hole, 0, TAU);
    b.clip();
    var wall = b.createLinearGradient(-ux * hole, -uy * hole, dx - ux * hole * 0.2, dy - uy * hole * 0.2);
    wall.addColorStop(0, '#8a95a8');
    wall.addColorStop(0.35, '#4a5263');
    wall.addColorStop(1, '#10131b');
    b.fillStyle = wall;
    b.fillRect(-hole - 1, -hole - 1, hole * 2 + 2, hole * 2 + 2);
    var far = b.createRadialGradient(dx, dy, 0, dx, dy, hole);
    far.addColorStop(0, U.rgba(accent, 0.55));
    far.addColorStop(0.6, 'rgba(12,8,24,0.95)');
    far.addColorStop(1, '#05060c');
    b.fillStyle = far;
    b.beginPath();
    b.arc(dx, dy, hole, 0, TAU);
    b.fill();
    b.restore();

    // ---- 縁取り・ネオンのリムライト ------------------------------------
    // 正面外周の面取り（左上が明るく右下が暗い）
    var bevelW = Math.max(1, r * 0.06);
    var bevel = b.createLinearGradient(-r, -r, r, r);
    bevel.addColorStop(0, 'rgba(255,255,255,0.85)');
    bevel.addColorStop(0.5, 'rgba(150,160,180,0.4)');
    bevel.addColorStop(1, 'rgba(14,16,24,0.9)');
    b.strokeStyle = bevel;
    b.lineWidth = bevelW;
    b.beginPath();
    b.arc(0, 0, r - bevelW / 2, 0, TAU);
    b.stroke();

    // 穴の縁（右下側に光が当たる）
    var lipW = Math.max(1, r * 0.05);
    var lip = b.createLinearGradient(-hole, -hole, hole, hole);
    lip.addColorStop(0, 'rgba(6,8,14,0.9)');
    lip.addColorStop(1, 'rgba(235,242,255,0.8)');
    b.strokeStyle = lip;
    b.lineWidth = lipW;
    b.beginPath();
    b.arc(0, 0, hole + lipW / 2, 0, TAU);
    b.stroke();

    // 外形に沿って発光するネオン
    b.save();
    silhouette(b);
    b.shadowColor = U.rgba(accent, 0.9);
    b.shadowBlur = 7 * dpr;
    b.strokeStyle = U.rgba(accent, 0.8);
    b.lineWidth = 1.4;
    b.stroke();
    b.shadowBlur = 0;
    b.strokeStyle = 'rgba(255,235,250,0.45)';
    b.lineWidth = 0.6;
    b.stroke();
    b.restore();

    return {
      canvas: canvas,
      ox: ox,
      oy: oy,
      w: w,
      h: h,
      // 回転する結束バンドの寸法（面取りの内側に収める）
      strapInner: hole - 0.5,
      strapOuter: r - bevelW,
      strapHalf: Math.max(1, r * 0.065),
      strapEdge: Math.max(0.6, r * 0.022),
      strapOffset: rng() * TAU,
      buckleInner: hole + (r - hole) * 0.5,
      buckleOuter: hole + (r - hole) * 0.5 + Math.max(2, r * 0.14)
    };
  };

  // 中心 (x,y) から角度 (c,s) の方向に伸びる帯（r0〜r1、半幅 hw）をパスに追加
  function addBand(ctx, x, y, c, s, r0, r1, hw) {
    ctx.moveTo(x + c * r0 - s * hw, y + s * r0 + c * hw);
    ctx.lineTo(x + c * r1 - s * hw, y + s * r1 + c * hw);
    ctx.lineTo(x + c * r1 + s * hw, y + s * r1 - c * hw);
    ctx.lineTo(x + c * r0 + s * hw, y + s * r0 - c * hw);
    ctx.closePath();
  }

  // 移動の残像（全コイルの本体より先に描く）
  CoilRenderer.prototype.drawTrail = function (ctx, coil) {
    if (!coil.vx && !coil.vy) return;
    var trail = this.config.coil.trailTime;
    var tx = coil.x - coil.vx * trail;
    var ty = coil.y - coil.vy * trail;
    var rgb = this.paletteRgb(coil.palette);
    var grad = ctx.createLinearGradient(tx, ty, coil.x, coil.y);
    grad.addColorStop(0, U.rgba(rgb, 0));
    grad.addColorStop(1, U.rgba(rgb, 0.2));
    ctx.strokeStyle = grad;
    ctx.lineWidth = coil.r * 1.3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(coil.x, coil.y);
    ctx.stroke();
  };

  CoilRenderer.prototype.drawBody = function (ctx, coil) {
    var s = this.getSprite(coil.r, coil.palette);
    var x = coil.x;
    var y = coil.y;
    ctx.drawImage(s.canvas, x - s.ox, y - s.oy, s.w, s.h);

    // 回転する結束バンド
    var base = coil.angle + s.strapOffset;
    ctx.beginPath();
    for (var k = 0; k < STRAP_COUNT; k++) {
      var a = base + (k * TAU) / STRAP_COUNT;
      addBand(ctx, x, y, Math.cos(a), Math.sin(a), s.strapInner, s.strapOuter, s.strapHalf);
    }
    ctx.fillStyle = STRAP_FILL;
    ctx.fill();

    ctx.beginPath();
    for (k = 0; k < STRAP_COUNT; k++) {
      a = base + (k * TAU) / STRAP_COUNT;
      var c = Math.cos(a);
      var sn = Math.sin(a);
      var e = s.strapHalf * 0.7;
      ctx.moveTo(x + c * s.strapInner + sn * e, y + sn * s.strapInner - c * e);
      ctx.lineTo(x + c * s.strapOuter + sn * e, y + sn * s.strapOuter - c * e);
    }
    ctx.strokeStyle = STRAP_EDGE;
    ctx.lineWidth = s.strapEdge;
    ctx.stroke();

    // 留め金
    ctx.beginPath();
    addBand(ctx, x, y, Math.cos(base), Math.sin(base), s.buckleInner, s.buckleOuter, s.strapHalf * 1.5);
    ctx.fillStyle = BUCKLE_FILL;
    ctx.fill();
  };

  DC.CoilRenderer = CoilRenderer;
})(typeof window !== 'undefined' ? window : globalThis);
