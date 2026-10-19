'use strict';

/*
 * フォークリフトの自動運転の経由地（単体テストと実ブラウザーのテストで共用）。
 * 実ブラウザーではこの関数の中身をそのままページに入れて使うため、外の変数を使わない。
 *
 *   fork: ForkliftMode / L: fork.layout() / F: CONFIG.forklift
 *   special: true なら、運ぶときに狭所エリアを抜けて高得点の出荷口へ行く
 * 返す値: 経由地の配列。最後の要素は final: true（コイル・出荷口の上。カーソルをそこに置く）
 */
function forkRoute(fork, L, F, special) {
  const P = (u, v) => ({ x: L.floor.x + u * L.floor.w, y: L.floor.y + v * L.floor.h });
  const t = fork.truck;
  const u = (t.x - L.floor.x) / L.floor.w;
  const v = (t.y - L.floor.y) / L.floor.h;
  // 狭所エリアのすり抜け（左から右）。荷の山の下・上・下を通る
  const slalom = [[0.47, 0.235], [0.6, 0.235], [0.65, 0.065], [0.72, 0.065], [0.77, 0.235], [0.845, 0.235]];
  const pts = [];
  const inHazard = u > 0.48 && v < 0.3;
  if (!fork.load) {
    const ready = fork.coils.filter((c) => c.refill <= 0);
    if (!ready.length) return [{ ...P(0.24, 0.5), final: true }];
    ready.sort((a, b) => Math.abs(F.coilSlots[a.slot][1] - v) - Math.abs(F.coilSlots[b.slot][1] - v));
    if (inHazard) {
      for (let i = slalom.length - 1; i >= 0; i--) if (slalom[i][0] < u - 0.02) pts.push(P(slalom[i][0], slalom[i][1]));
      pts.push(P(0.325, 0.47));
    } else {
      if (u > 0.6) pts.push(P(0.75, 0.83), P(0.56, 0.83));
      if (u > 0.36) pts.push(P(0.5, 0.47), P(0.325, 0.47));
    }
    pts.push(P(0.22, F.coilSlots[ready[0].slot][1]));
    pts.push({ ...L.slots[ready[0].slot], final: true });
    return pts;
  }
  if (special) {
    if (u < 0.36) pts.push(P(0.24, 0.47), P(0.325, 0.47));
    for (const s of slalom) if (s[0] > u + 0.02) pts.push(P(s[0], s[1]));
    const d = L.docks[L.special];
    pts.push({ x: d.cx, y: d.cy, final: true });
    return pts;
  }
  const dy = F.docks[fork.target][1];
  if (u < 0.36) pts.push(P(0.24, 0.47), P(0.325, 0.47));
  if (u < 0.6) pts.push(P(0.5, 0.47), P(0.56, 0.83), P(0.75, 0.83));
  pts.push(P(0.8, dy));
  const d = L.docks[fork.target];
  pts.push({ x: d.cx, y: d.cy, final: true });
  return pts;
}

module.exports = { forkRoute };
