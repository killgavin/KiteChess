import { BoardView, pieceImage } from './board.js';
import { EngineClient, LEVELS } from './engine.js';
import { GameController, parseUci, pvToSan } from './game.js';
import {
  defaultState,
  hintAllowedForGame,
  loadState,
  saveState,
  twoPlayerHintLocked,
  updateProfile,
} from './storage.js';

const $ = (id) => document.getElementById(id);
const els = {
  boardRoot: $('board-root'),
  status: $('status'),
  message: $('message'),
  topPlayer: $('top-player'),
  bottomPlayer: $('bottom-player'),
  profileDad: $('profile-dad'),
  profileSon: $('profile-son'),
  mode: $('mode-select'),
  playerColor: $('player-color-select'),
  playerColorRow: $('player-color-row'),
  level: $('level-select'),
  levelRow: $('level-row'),
  hintEnabled: $('hint-enabled'),
  hintRow: $('hint-row'),
  twoHintAllowed: $('two-hint-allowed'),
  twoHintRow: $('two-hint-row'),
  settingsNote: $('settings-note'),
  newGame: $('new-game'),
  flip: $('flip-board'),
  undo: $('undo'),
  resign: $('resign'),
  showHint: $('show-hint'),
  retryEngine: $('retry-engine'),
  hintOutput: $('hint-output'),
  moveList: $('move-list'),
  promotionDialog: $('promotion-dialog'),
  promotionCancel: $('promotion-cancel'),
};

let state = loadState();
let game;
let loadMessage = '';
try {
  game = GameController.fromSaved(state.game);
} catch {
  const fallback = defaultState();
  state.game = fallback.game;
  game = GameController.fromSaved(state.game);
  loadMessage = '保存的棋局資料損壞，已重置為新局；父子設定保留。';
}

const engine = new EngineClient();
let selected = null;
let legalTargets = [];
let hint = null;
let hintText = '';
let thinking = false;
let hintThinking = false;
let engineFailed = false;
let pendingPromotion = null;
let searchToken = null;

const board = new BoardView(els.boardRoot, onSquareClick);

function profileName(id) {
  return id === 'son' ? '兒子' : '爸爸';
}

function colorName(color) {
  return color === 'w' ? '白方' : '黑方';
}

function setMessage(text = '') {
  els.message.textContent = text;
}

function persist() {
  state.game = game.serialize({
    mode: state.game.mode,
    playerColor: state.game.playerColor,
    level: state.game.level,
    profile: state.game.profile,
    hintEnabled: state.game.hintEnabled,
    twoPlayerHintAllowed: state.game.twoPlayerHintAllowed,
    flipped: state.game.flipped,
    cooldown: state.game.cooldown,
    started: state.game.started || game.moves.length > 0,
  });
  saveState(state);
}

function syncControlsFromProfile() {
  const profile = state.profiles[state.activeProfile];
  els.mode.value = profile.mode;
  els.playerColor.value = profile.playerColor;
  els.level.value = String(profile.level);
  els.hintEnabled.checked = profile.hintEnabled;
  els.twoHintAllowed.checked = profile.twoPlayerHintAllowed;
}

function pendingSettings() {
  return {
    mode: els.mode.value,
    playerColor: els.playerColor.value,
    level: Number(els.level.value),
    hintEnabled: els.hintEnabled.checked,
    twoPlayerHintAllowed: els.twoHintAllowed.checked,
  };
}

function isHumanTurn() {
  if (game.status().over) return false;
  return state.game.mode === 'two' || game.turn() === state.game.playerColor;
}

function canRequestHint() {
  return !thinking && !hintThinking && !game.status().over && isHumanTurn() && hintAllowedForGame(state.game);
}

function cancelSearch() {
  if (searchToken) searchToken.cancelled = true;
  searchToken = null;
  thinking = false;
  hintThinking = false;
  engine.cancelCurrent();
}

function clearHint() {
  hint = null;
  hintText = '';
}

function refresh(animation = null) {
  const status = game.status();
  board.render({
    game,
    flipped: state.game.flipped,
    selected,
    legalTargets,
    lastMove: game.lastMove(),
    hint,
    animation,
    interactive: isHumanTurn() && !thinking && !pendingPromotion,
  });

  els.status.textContent = thinking
    ? `電腦思考中（${LEVELS[state.game.level].label}）…`
    : hintThinking
      ? '正在計算建議步…'
      : status.text;
  els.hintOutput.textContent = hintText;
  renderPlayerBars();
  renderMoveList();
  syncControlStates();
}

function renderPlayerBars() {
  const captured = game.captured();
  const topColor = state.game.flipped ? 'w' : 'b';
  const bottomColor = topColor === 'w' ? 'b' : 'w';
  renderPlayerBar(els.topPlayer, topColor, captured);
  renderPlayerBar(els.bottomPlayer, bottomColor, captured);
}

function renderPlayerBar(element, color, captured) {
  const pieces = color === 'w' ? captured.byWhite : captured.byBlack;
  const diff = color === 'w' ? captured.diff : -captured.diff;
  let label = colorName(color);
  if (state.game.mode === 'ai') {
    label += color === state.game.playerColor
      ? ` · ${profileName(state.game.profile)}`
      : ` · 電腦 ${LEVELS[state.game.level].label}`;
  }
  element.innerHTML = '';
  const name = document.createElement('span');
  name.textContent = label;
  const capturedSpan = document.createElement('span');
  capturedSpan.className = 'captured-pieces';
  capturedSpan.setAttribute('aria-label', pieces.length ? `已吃掉 ${pieces.length} 子` : '尚未吃子');
  for (const piece of pieces) {
    const img = document.createElement('img');
    img.src = pieceImage(piece);
    img.alt = '';
    capturedSpan.append(img);
  }
  if (diff > 0) {
    const diffSpan = document.createElement('span');
    diffSpan.className = 'material-diff';
    diffSpan.textContent = `+${diff}`;
    capturedSpan.append(diffSpan);
  }
  element.append(name, capturedSpan);
}

function renderMoveList() {
  const san = game.historySan();
  els.moveList.innerHTML = '';
  for (let i = 0; i < san.length; i += 2) {
    const li = document.createElement('li');
    li.textContent = san[i + 1] ? `${san[i]}　${san[i + 1]}` : san[i];
    els.moveList.append(li);
  }
  els.moveList.scrollTop = els.moveList.scrollHeight;
}

function syncControlStates() {
  els.profileDad.classList.toggle('active', state.activeProfile === 'dad');
  els.profileSon.classList.toggle('active', state.activeProfile === 'son');
  const pending = pendingSettings();
  els.playerColorRow.hidden = pending.mode !== 'ai';
  els.levelRow.hidden = pending.mode !== 'ai';
  els.hintRow.hidden = pending.mode !== 'ai';
  els.twoHintRow.hidden = pending.mode !== 'two';

  const locked = twoPlayerHintLocked(state.game);
  els.twoHintAllowed.disabled = locked && pending.mode === 'two';
  if (locked && pending.mode === 'two') els.twoHintAllowed.checked = state.game.twoPlayerHintAllowed;

  const notes = [];
  if (state.activeProfile !== state.game.profile) {
    notes.push(`目前棋局是${profileName(state.game.profile)}的設定；切換到${profileName(state.activeProfile)}不會遺失棋局，開新局後套用${profileName(state.activeProfile)}設定。`);
  }
  if (pending.mode !== state.game.mode
    || (pending.mode === 'ai' && pending.playerColor !== state.game.playerColor)
    || (pending.mode === 'two' && !locked && pending.twoPlayerHintAllowed !== state.game.twoPlayerHintAllowed)) {
    notes.push('模式、執色與雙人提示許可需按「開新局」才套用，目前棋局不變。');
  }
  if (locked) notes.push('雙人提示許可已於開局時鎖定，本局不能更改。');
  els.settingsNote.textContent = notes.join(' ');

  els.showHint.disabled = !canRequestHint();
  els.undo.disabled = game.moves.length === 0;
  els.resign.disabled = game.status().over || game.moves.length === 0;
  els.retryEngine.hidden = !engineFailed;
}

function onSquareClick(square) {
  if (!isHumanTurn() || thinking || pendingPromotion) return;
  setMessage('');
  if (selected) {
    const targets = legalTargets.filter((move) => move.to === square);
    if (targets.length) {
      if (targets.some((move) => move.promotion)) {
        pendingPromotion = { from: selected, to: square, color: game.turn() };
        openPromotionDialog();
        refresh();
        return;
      }
      doMove({ from: selected, to: square });
      return;
    }
  }
  const piece = game.pieceAt(square);
  if (piece?.color === game.turn()) {
    selected = square;
    legalTargets = game.legalMoves(square);
  } else {
    selected = null;
    legalTargets = [];
  }
  refresh();
}

function doMove(input, { byAi = false } = {}) {
  const move = game.move(input);
  if (!move) {
    setMessage('這一步不合法。');
    return false;
  }
  selected = null;
  legalTargets = [];
  clearHint();
  state.game.started = true;
  persist();
  const animation = byAi
    ? { from: move.from, to: move.to, piece: game.pieceAt(move.to) }
    : null;
  refresh(animation);
  maybeAiMove();
  return true;
}

async function maybeAiMove() {
  if (state.game.mode !== 'ai' || game.status().over || game.turn() === state.game.playerColor) return;
  const token = { cancelled: false };
  searchToken = token;
  thinking = true;
  refresh();
  try {
    const result = await engine.search({
      initialFen: game.initialFen,
      moves: [...game.moves],
      level: state.game.level,
      cooldown: state.game.cooldown,
      token,
    });
    if (token.cancelled || result.cancelled) return;
    thinking = false;
    searchToken = null;
    if (!result.move || !game.isLegalUci(result.move)) {
      engineFailed = true;
      setMessage('引擎回傳不合法走法，已停止電腦走子；可重試引擎或改玩雙人。');
      refresh();
      return;
    }
    state.game.cooldown = result.cooldownAfter ?? state.game.cooldown;
    engineFailed = false;
    doMove(result.move, { byAi: true });
  } catch (error) {
    if (token.cancelled) return;
    thinking = false;
    searchToken = null;
    engineFailed = true;
    setMessage(`引擎載入或搜尋失敗：${error.message}。雙人模式仍可玩，或按「重試引擎」。`);
    refresh();
  }
}

async function requestHint() {
  if (!canRequestHint()) {
    if (state.game.mode === 'two' && !state.game.twoPlayerHintAllowed) {
      setMessage('本局開局前未允許雙人提示，不能中途開啟。');
    } else if (state.game.mode === 'ai' && !state.game.hintEnabled) {
      setMessage('建議步目前關閉。');
    }
    return;
  }
  const token = { cancelled: false };
  searchToken = token;
  hintThinking = true;
  clearHint();
  refresh();
  try {
    const result = await engine.search({
      initialFen: game.initialFen,
      moves: [...game.moves],
      level: 5,
      hint: true,
      token,
    });
    if (token.cancelled || result.cancelled) return;
    hintThinking = false;
    searchToken = null;
    const parsed = parseUci(result.move);
    if (!parsed || !game.isLegalUci(result.move)) throw new Error('引擎建議步不合法');
    hint = parsed;
    const pvSan = pvToSan(game.initialFen, game.moves, result.pv?.length ? result.pv : [result.move]);
    hintText = `建議：${pvSan}`;
    engineFailed = false;
    refresh();
  } catch (error) {
    if (token.cancelled) return;
    hintThinking = false;
    searchToken = null;
    engineFailed = true;
    setMessage(`建議步計算失敗：${error.message}。可按「重試引擎」。`);
    refresh();
  }
}

function startNewGame() {
  const pending = pendingSettings();
  if (game.moves.length > 0 && !game.status().over) {
    const ok = confirm('目前棋局尚未結束，開新局會覆蓋它。確定要開新局嗎？');
    if (!ok) return;
  }
  cancelSearch();
  const profile = state.profiles[state.activeProfile];
  game = new GameController();
  state.game = {
    initialFen: game.initialFen,
    moves: [],
    mode: pending.mode,
    playerColor: pending.playerColor,
    level: pending.level,
    profile: state.activeProfile,
    hintEnabled: pending.hintEnabled,
    twoPlayerHintAllowed: pending.twoPlayerHintAllowed,
    flipped: (pending.mode === 'ai' && pending.playerColor === 'b') || profile.flipped,
    resigned: null,
    cooldown: 0,
    started: false,
  };
  selected = null;
  legalTargets = [];
  clearHint();
  setMessage('');
  persist();
  refresh();
  maybeAiMove();
}

function undoMove() {
  cancelSearch();
  clearHint();
  selected = null;
  legalTargets = [];
  if (state.game.mode === 'two') {
    game.undo(1);
  } else if (game.turn() === state.game.playerColor) {
    if (game.moves.length < 2) {
      setMessage('目前只有電腦走過一步；要重新開始請按「開新局」。');
      refresh();
      return;
    }
    game.undo(2);
  } else {
    game.undo(1);
  }
  state.game.cooldown = 0;
  persist();
  refresh();
}

function resignGame() {
  const color = state.game.mode === 'ai' ? state.game.playerColor : game.turn();
  const label = state.game.mode === 'ai' ? profileName(state.game.profile) : colorName(color);
  if (!confirm(`確定要讓${label}認輸嗎？`)) return;
  cancelSearch();
  clearHint();
  game.resign(color);
  persist();
  refresh();
}

function switchProfile(profileId) {
  if (state.activeProfile === profileId) return;
  state.activeProfile = profileId;
  syncControlsFromProfile();
  persist();
  refresh();
}

function openPromotionDialog() {
  els.promotionDialog.hidden = false;
  for (const button of els.promotionDialog.querySelectorAll('[data-promotion]')) {
    const type = button.dataset.promotion;
    button.innerHTML = '';
    const img = document.createElement('img');
    img.src = pieceImage({ type, color: pendingPromotion.color });
    img.alt = '';
    img.width = 56;
    img.height = 56;
    const label = document.createElement('span');
    label.textContent = { q: '后', r: '車', b: '象', n: '馬' }[type];
    button.append(img, label);
  }
}

function closePromotionDialog() {
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  refresh();
}

els.profileDad.addEventListener('click', () => switchProfile('dad'));
els.profileSon.addEventListener('click', () => switchProfile('son'));
els.newGame.addEventListener('click', startNewGame);
els.undo.addEventListener('click', undoMove);
els.resign.addEventListener('click', resignGame);
els.showHint.addEventListener('click', requestHint);
els.flip.addEventListener('click', () => {
  state.game.flipped = !state.game.flipped;
  updateProfile(state, state.activeProfile, { flipped: state.game.flipped });
  persist();
  refresh();
});
els.retryEngine.addEventListener('click', async () => {
  cancelSearch();
  setMessage('正在重新載入引擎…');
  try {
    await engine.retry();
    engineFailed = false;
    setMessage('');
    refresh();
    maybeAiMove();
  } catch (error) {
    engineFailed = true;
    setMessage(`引擎仍無法載入：${error.message}。雙人模式仍可玩。`);
    refresh();
  }
});

for (const element of [els.mode, els.playerColor, els.twoHintAllowed]) {
  element.addEventListener('change', () => {
    const pending = pendingSettings();
    updateProfile(state, state.activeProfile, {
      mode: pending.mode,
      playerColor: pending.playerColor,
      twoPlayerHintAllowed: pending.twoPlayerHintAllowed,
    });
    persist();
    refresh();
  });
}

els.level.addEventListener('change', () => {
  const level = Number(els.level.value);
  updateProfile(state, state.activeProfile, { level });
  if (state.game.mode === 'ai') state.game.level = level;
  persist();
  refresh();
});

els.hintEnabled.addEventListener('change', () => {
  updateProfile(state, state.activeProfile, { hintEnabled: els.hintEnabled.checked });
  if (state.game.mode === 'ai') {
    state.game.hintEnabled = els.hintEnabled.checked;
    if (!els.hintEnabled.checked) {
      if (hintThinking) cancelSearch();
      clearHint();
    }
  }
  persist();
  refresh();
});

els.promotionDialog.addEventListener('click', (event) => {
  const button = event.target.closest('[data-promotion]');
  if (!button || !pendingPromotion) return;
  const move = { ...pendingPromotion, promotion: button.dataset.promotion };
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  doMove(move);
});
els.promotionCancel.addEventListener('click', closePromotionDialog);

window.addEventListener('beforeunload', persist);

syncControlsFromProfile();
if (loadMessage) setMessage(loadMessage);
persist();
refresh();
maybeAiMove();
