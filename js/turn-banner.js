// 雙人近滿版回合橫幅的純狀態計算：上下方顏色跟隨棋盤翻轉方向
// （flipped=false 白方在下、黑方在上；翻轉後對調），輪到的一方
// 醒目、等待方淡化；被將軍與終局結果也由這裡決定文案，app.js
// 只負責把結果套到 DOM，CSS 負責直向上下／橫向左右的呈現。

function colorName(color) {
  return color === 'w' ? '白方' : '黑方';
}

function sideState(color, { turn, inCheck, over, winner }) {
  const name = colorName(color);
  if (over && winner) {
    return {
      color,
      text: color === winner ? `${name}勝` : name,
      active: color === winner,
      check: false,
    };
  }
  if (over) {
    // 和棋：兩側都顯示「和棋」，不分明暗。
    return { color, text: '和棋', active: true, check: false };
  }
  const active = color === turn;
  const check = active && inCheck;
  return {
    color,
    text: check ? `${name}被將軍` : `輪到${name}`,
    active,
    check,
  };
}

// status: game.status() 的 { over, inCheck, winner }；turn: game.turn()。
// 回傳 { top, bottom, tone }，tone 供頁面底色微變（white／black／draw）。
export function turnBannerState({ turn, inCheck = false, over = false, winner = null, flipped = false }) {
  const bottomColor = flipped ? 'b' : 'w';
  const topColor = flipped ? 'w' : 'b';
  const context = { turn, inCheck, over, winner };
  const tone = over && !winner ? 'draw' : (over ? winner : turn) === 'w' ? 'white' : 'black';
  return {
    top: sideState(topColor, context),
    bottom: sideState(bottomColor, context),
    tone,
  };
}
