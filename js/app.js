import { BoardView, pieceImage } from './board.js';
import { EngineClient, LEVELS } from './engine.js';
import { GameController, parseUci, pvToSan } from './game.js';
import {
  defaultState,
  loadState,
  saveState,
  teachingEnabledForGame,
  twoPlayerTeachingLocked,
  updateProfile,
} from './storage.js';
import {
  TrialLimiter,
  clearTeachingState,
  createTeachingState,
  detectDangers,
  evaluateTrial,
  selectCandidates,
} from './teaching.js';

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
  teachingEnabled: $('teaching-enabled'),
  settingsNote: $('settings-note'),
  newGame: $('new-game'),
  flip: $('flip-board'),
  undo: $('undo'),
  resign: $('resign'),
  showHint: $('show-hint'),
  confirmTrial: $('confirm-trial'),
  retryTrial: $('retry-trial'),
  cancelHint: $('cancel-hint'),
  teachingLabel: $('teaching-label'),
  teachingStage: $('teaching-stage'),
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
let thinking = false;
let hintThinking = false;
let engineFailed = false;
let pendingPromotion = null;
let searchToken = null; // AI move search
let hintToken = null; // teaching hint / trial-response search
let pendingTeaching = null; // teaching choice for the next game when pending mode differs
let dangerFlashKey = '';

const teach = createTeachingState();
const trialLimiter = new TrialLimiter();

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

function positionId() {
  return `${game.moves.length}:${game.fen()}`;
}

function teachingOn() {
  return teachingEnabledForGame(state.game);
}

function persist() {
  state.game = game.serialize({
    mode: state.game.mode,
    playerColor: state.game.playerColor,
    level: state.game.level,
    profile: state.game.profile,
    teaching: state.game.teaching,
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
}

function pendingSettings() {
  return {
    mode: els.mode.value,
    playerColor: els.playerColor.value,
    level: Number(els.level.value),
  };
}

// Teaching value the checkbox should show for the pending settings:
// current game when the mode matches, otherwise the next game's default
// (AI: last global choice; two-player: off) unless the user just toggled it.
function pendingTeachingValue() {
  const pending = pendingSettings();
  if (pending.mode === state.game.mode) return state.game.teaching;
  if (pendingTeaching !== null) return pendingTeaching;
  return pending.mode === 'two' ? false : state.teaching;
}

function isHumanTurn() {
  if (game.status().over) return false;
  return state.game.mode === 'two' || game.turn() === state.game.playerColor;
}

function canRequestHint() {
  return teachingOn() && !thinking && !hintThinking && !game.status().over && isHumanTurn();
}

function cancelAiSearch() {
  if (searchToken) searchToken.cancelled = true;
  searchToken = null;
  thinking = false;
  engine.cancelCurrent();
}

function cancelHintSearch() {
  if (hintToken) hintToken.cancelled = true;
  hintToken = null;
  hintThinking = false;
  engine.cancelCurrent();
}

function clearTeach() {
  if (hintToken) cancelHintSearch();
  clearTeachingState(teach);
}

function currentDangers() {
  if (!teachingOn() || thinking || teach.stage === 'trial' || !isHumanTurn()) return [];
  return detectDangers(game.fen(), game.turn());
}

function refresh(animation = null) {
  const status = game.status();
  const dangers = currentDangers();
  const dangerKey = `${positionId()}|${dangers.map((d) => d.square).join(',')}`;
  const dangerFlash = dangers.length > 0 && dangerKey !== dangerFlashKey;
  if (dangers.length) dangerFlashKey = dangerKey;

  board.render({
    game,
    flipped: state.game.flipped,
    selected,
    legalTargets,
    lastMove: game.lastMove(),
    hint: teach.stage === 'trial' && !teach.trialArrow ? null : teach.arrow,
    dangers,
    dangerFlash,
    candidateSquares: teach.candidates.map((candidate) => candidate.square),
    trial: teach.trial,
    responseArrow: teach.responseArrow,
    animation,
    interactive: isHumanTurn() && !thinking && !pendingPromotion,
  });

  els.status.textContent = thinking
    ? `電腦思考中（${LEVELS[state.game.level].label}）…`
    : hintThinking
      ? '正在計算提示…'
      : teach.stage === 'trial'
        ? '試走中，尚未走子'
        : status.text;
  els.teachingLabel.textContent = `教學：${teachingOn() ? '開' : '關'}`;
  els.teachingLabel.classList.toggle('teaching-off', !teachingOn());
  els.teachingStage.textContent = teach.stage === 'candidates'
    ? '圈起來的棋子可以考慮，也可以選其他棋子試走'
    : teach.stage === 'trial'
      ? teach.responseText
      : '';
  els.hintOutput.textContent = teach.stage === 'arrow' || teach.trialArrow ? teach.arrowText : '';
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

  const locked = twoPlayerTeachingLocked(state.game);
  els.teachingEnabled.checked = pendingTeachingValue();
  els.teachingEnabled.disabled = locked && pending.mode === 'two';

  const notes = [];
  if (state.activeProfile !== state.game.profile) {
    notes.push(`目前棋局是${profileName(state.game.profile)}的設定；切換到${profileName(state.activeProfile)}不會遺失棋局，開新局後套用${profileName(state.activeProfile)}設定。`);
  }
  if (pending.mode !== state.game.mode
    || (pending.mode === 'ai' && pending.playerColor !== state.game.playerColor)) {
    notes.push('模式與執色需按「開新局」才套用，目前棋局不變；教學模式將依勾選套用到新局。');
  }
  if (locked) notes.push('雙人教學模式已於開局時鎖定，本局不能更改。');
  els.settingsNote.textContent = notes.join(' ');

  const inTrial = teach.stage === 'trial';
  els.showHint.hidden = inTrial && teach.returnStage === 'arrow';
  els.showHint.textContent = teach.stage === 'candidates' || inTrial
    ? '看走法箭頭'
    : teach.stage === 'arrow'
      ? '關閉提示'
      : '提示';
  els.showHint.disabled = inTrial
    ? teach.returnStage === 'arrow' || hintThinking
    : !canRequestHint() && teach.stage !== 'arrow';
  els.confirmTrial.hidden = !inTrial;
  els.retryTrial.hidden = !inTrial;
  els.cancelHint.hidden = teach.stage !== 'candidates';
  els.undo.hidden = inTrial;
  els.undo.disabled = game.moves.length === 0 || thinking;
  els.resign.disabled = game.status().over || game.moves.length === 0 || inTrial;
  els.retryEngine.hidden = !engineFailed;
}

function selectSquare(square) {
  const piece = game.pieceAt(square);
  if (piece?.color === game.turn()) {
    selected = square;
    legalTargets = game.legalMoves(square);
  } else {
    selected = null;
    legalTargets = [];
  }
}

function onSquareClick(square) {
  if (!isHumanTurn() || thinking || pendingPromotion) return;
  setMessage('');

  if (teach.stage === 'trial') {
    if (square === teach.trial.from) {
      exitTrial();
      selectSquare(square);
      refresh();
      return;
    }
    const targets = selected ? legalTargets.filter((move) => move.to === square) : [];
    if (targets.length) {
      chooseDestination(targets);
      return;
    }
    if (game.pieceAt(square)?.color === game.turn()) {
      exitTrial();
      selectSquare(square);
      refresh();
    }
    return;
  }

  if (selected) {
    const targets = legalTargets.filter((move) => move.to === square);
    if (targets.length) {
      chooseDestination(targets);
      return;
    }
  }
  selectSquare(square);
  refresh();
}

// A destination was chosen for the selected piece. Inside the hint flow this
// is a trial preview; otherwise it is a normal two-tap move.
function chooseDestination(targets) {
  const inHintFlow = teach.stage === 'candidates' || teach.stage === 'arrow' || teach.stage === 'trial';
  if (targets.some((move) => move.promotion)) {
    pendingPromotion = { from: selected, to: targets[0].to, color: game.turn(), trial: inHintFlow };
    openPromotionDialog();
    refresh();
    return;
  }
  if (inHintFlow) enterTrial(targets[0]);
  else doMove({ from: selected, to: targets[0].to });
}

function trialObject(move) {
  const piece = game.pieceAt(move.from);
  const trial = {
    from: move.from,
    to: move.to,
    promotion: move.promotion,
    piece: { type: move.promotion || piece.type, color: piece.color },
    capturedSquare: null,
    rookFrom: null,
    rookTo: null,
    rookPiece: null,
  };
  if (move.flags?.includes('e')) {
    trial.capturedSquare = `${move.to[0]}${move.from[1]}`;
  }
  if (move.flags?.includes('k') || move.flags?.includes('q')) {
    const rank = piece.color === 'w' ? '1' : '8';
    trial.rookFrom = `${move.flags.includes('k') ? 'h' : 'a'}${rank}`;
    trial.rookTo = `${move.flags.includes('k') ? 'f' : 'd'}${rank}`;
    trial.rookPiece = { type: 'r', color: piece.color };
  }
  return trial;
}

function enterTrial(move) {
  const limit = trialLimiter.tryUse(positionId(), move.to);
  if (!limit.ok) {
    clearTeach();
    setMessage('本回合試走預覽已用完；再點一次目的地即可正常走子，也可以按「提示」看走法箭頭。');
    refresh();
    return;
  }
  if (teach.stage !== 'trial') teach.returnStage = teach.stage;
  if (hintThinking) cancelHintSearch();
  teach.trial = trialObject(move);
  teach.trialArrow = false;
  teach.stage = 'trial';
  teach.responseArrow = null;
  teach.responseText = '';
  selected = move.from;
  legalTargets = game.legalMoves(move.from);

  const uci = `${move.from}${move.to}${move.promotion || ''}`;
  const evaluation = evaluateTrial(game.fen(), uci);
  refresh();
  if (evaluation?.triggers.length) {
    teach.responseText = '對手可能這樣回…';
    refresh();
    requestResponseArrow(uci);
  }
}

function exitTrial() {
  if (hintThinking) cancelHintSearch();
  teach.stage = teach.returnStage;
  teach.trial = null;
  teach.trialArrow = false;
  teach.responseArrow = null;
  teach.responseText = '';
}

async function requestResponseArrow(trialUci) {
  const token = { cancelled: false };
  hintToken = token;
  const atPosition = positionId();
  try {
    const result = await engine.search({
      initialFen: game.initialFen,
      moves: [...game.moves, trialUci],
      hint: true,
      multipv: 1,
      searchTimeoutMs: 3000,
      token,
    });
    if (token.cancelled || result.cancelled) return;
    if (teach.stage !== 'trial' || positionId() !== atPosition) return;
    const parsed = parseUci(result.move);
    if (parsed) {
      teach.responseArrow = parsed;
      teach.responseText = '對手可能這樣回';
    } else {
      teach.responseText = '對手可能有強力回應';
    }
    refresh();
  } catch {
    if (token.cancelled) return;
    if (teach.stage === 'trial' && positionId() === atPosition) {
      teach.responseText = '對手可能有強力回應';
      refresh();
    }
  } finally {
    if (hintToken === token) hintToken = null;
  }
}

function doMove(input, { byAi = false } = {}) {
  const move = game.move(input);
  if (!move) {
    setMessage('這一步不合法。');
    return false;
  }
  if (hintToken) cancelHintSearch();
  selected = null;
  legalTargets = [];
  clearTeachingState(teach);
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

function showArrow() {
  const best = teach.candidates[0];
  if (!best) return;
  teach.arrow = { from: best.from, to: best.to, promotion: best.promotion };
  const pvSan = pvToSan(game.initialFen, game.moves, best.pv?.length ? best.pv : [best.move]);
  teach.arrowText = `建議：${pvSan}`;
  if (teach.stage === 'trial') { teach.returnStage = 'arrow'; teach.trialArrow = true; }
  else teach.stage = 'arrow';
  refresh();
}

async function requestHint() {
  if (teach.stage === 'arrow') {
    clearTeach();
    refresh();
    return;
  }
  if (teach.stage === 'candidates' || teach.stage === 'trial') {
    showArrow();
    return;
  }
  if (!canRequestHint()) {
    if (!teachingOn()) {
      setMessage(state.game.mode === 'two'
        ? '本局開局前未開啟教學模式，不能中途開啟。'
        : '教學模式目前關閉。');
    }
    return;
  }
  const token = { cancelled: false };
  hintToken = token;
  const atPosition = positionId();
  hintThinking = true;
  refresh();
  try {
    const result = await engine.search({
      initialFen: game.initialFen,
      moves: [...game.moves],
      hint: true,
      multipv: 8,
      searchTimeoutMs: 3000,
      token,
    });
    if (token.cancelled || result.cancelled) return;
    hintThinking = false;
    hintToken = null;
    if (positionId() !== atPosition) return; // stale result, position moved on
    const candidates = selectCandidates(result.candidates || [], game.fen(), currentDangers());
    if (!candidates.length || !game.isLegalUci(candidates[0].move)) {
      throw new Error('引擎提示不合法');
    }
    teach.candidates = candidates;
    teach.stage = 'candidates';
    engineFailed = false;
    refresh();
  } catch (error) {
    if (token.cancelled) return;
    hintThinking = false;
    hintToken = null;
    setMessage(`提示計算失敗：${error.message}。可再按一次「提示」重試，對局不受影響。`);
    refresh();
  }
}

function startNewGame() {
  const pending = pendingSettings();
  if (game.moves.length > 0 && !game.status().over) {
    const ok = confirm('目前棋局尚未結束，開新局會覆蓋它。確定要開新局嗎？');
    if (!ok) return;
  }
  cancelAiSearch();
  clearTeach();
  trialLimiter.clear();
  const profile = state.profiles[state.activeProfile];
  const teaching = pendingTeachingValue();
  state.teaching = teaching;
  pendingTeaching = null;
  game = new GameController();
  state.game = {
    initialFen: game.initialFen,
    moves: [],
    mode: pending.mode,
    playerColor: pending.playerColor,
    level: pending.level,
    profile: state.activeProfile,
    teaching,
    flipped: (pending.mode === 'ai' && pending.playerColor === 'b') || profile.flipped,
    resigned: null,
    cooldown: 0,
    started: false,
  };
  selected = null;
  legalTargets = [];
  setMessage('');
  persist();
  refresh();
  maybeAiMove();
}

function undoMove() {
  cancelAiSearch();
  clearTeach();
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
  cancelAiSearch();
  clearTeach();
  game.resign(color);
  persist();
  refresh();
}

function switchProfile(profileId) {
  if (state.activeProfile === profileId) return;
  state.activeProfile = profileId;
  pendingTeaching = null;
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
els.confirmTrial.addEventListener('click', () => {
  if (teach.stage !== 'trial' || !teach.trial) return;
  const { from, to, promotion } = teach.trial;
  doMove({ from, to, promotion });
});
els.retryTrial.addEventListener('click', () => {
  if (teach.stage !== 'trial') return;
  exitTrial();
  selected = null;
  legalTargets = [];
  refresh();
});
els.cancelHint.addEventListener('click', () => {
  clearTeach();
  refresh();
});
els.flip.addEventListener('click', () => {
  clearTeach();
  state.game.flipped = !state.game.flipped;
  updateProfile(state, state.activeProfile, { flipped: state.game.flipped });
  persist();
  refresh();
});
els.retryEngine.addEventListener('click', async () => {
  cancelAiSearch();
  clearTeach();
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

for (const element of [els.mode, els.playerColor]) {
  element.addEventListener('change', () => {
    const pending = pendingSettings();
    pendingTeaching = null;
    updateProfile(state, state.activeProfile, {
      mode: pending.mode,
      playerColor: pending.playerColor,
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

els.teachingEnabled.addEventListener('change', () => {
  const pending = pendingSettings();
  const value = els.teachingEnabled.checked;
  if (pending.mode !== state.game.mode) {
    // Choice for the next game only; the current game is untouched.
    pendingTeaching = value;
    refresh();
    return;
  }
  if (twoPlayerTeachingLocked(state.game)) {
    refresh();
    return;
  }
  // AI mode: applies immediately. Two-player before the first move: this is
  // the pre-game decision, locked once the game starts.
  state.game.teaching = value;
  state.teaching = value;
  clearTeach();
  persist();
  refresh();
});

els.promotionDialog.addEventListener('click', (event) => {
  const button = event.target.closest('[data-promotion]');
  if (!button || !pendingPromotion) return;
  const pending = pendingPromotion;
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  if (pending.trial) {
    const move = game.legalMoves(pending.from)
      .find((m) => m.to === pending.to && m.promotion === button.dataset.promotion);
    if (move) enterTrial(move);
    else refresh();
  } else {
    doMove({ from: pending.from, to: pending.to, promotion: button.dataset.promotion });
  }
});
els.promotionCancel.addEventListener('click', closePromotionDialog);

window.addEventListener('beforeunload', persist);

syncControlsFromProfile();
if (loadMessage) setMessage(loadMessage);
persist();
refresh();
maybeAiMove();
