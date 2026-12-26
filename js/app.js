import { BoardView, pieceImage } from './board.js';
import { EngineClient, LEVELS } from './engine.js';
import { GameController, normalizeFenInput, parseUci, pvToSan } from './game.js';
import {
  applyLevelChange,
  applyTeachingChange,
  defaultState,
  loadState,
  saveState,
  teachingEnabledForGame,
  teachingForNewGame,
  twoPlayerTeachingLocked,
  updateSettings,
} from './storage.js';
import {
  TrialLimiter,
  chooseResponseArrow,
  clearTeachingState,
  createTeachingState,
  destinationAction,
  detectDangers,
  evaluateTrial,
  isCurrentTrialResponse,
  selectCandidates,
  stageAfterTrialQuotaExceeded,
  teachingStageText,
} from './teaching.js';
import { turnBannerState } from './turn-banner.js';

const $ = (id) => document.getElementById(id);
const els = {
  boardRoot: $('board-root'),
  status: $('status'),
  message: $('message'),
  mode: $('mode-select'),
  playerColor: $('player-color-select'),
  level: $('level-select'),
  teachingEnabled: $('teaching-enabled'),
  fenText: $('fen-text'),
  exportFen: $('export-fen'),
  importFen: $('import-fen'),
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
  teachingBar: $('teaching-bar'),
  quickActions: $('quick-actions'),
  sidePanel: $('side-panel'),
  panelFab: $('panel-fab'),
  controlPanel: $('control-panel'),
  turnBannerTop: $('turn-banner-top'),
  turnBannerBottom: $('turn-banner-bottom'),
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
  loadMessage = '保存的棋局資料損壞，已重置為新局；設定保留。';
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
let animating = false;
let animationTimer = null;
let dangersCache = { key: '', value: [] };

const teach = createTeachingState();
const trialLimiter = new TrialLimiter();

const board = new BoardView(els.boardRoot, onSquareClick);

// ---------- 雙人對戰近滿版（觸控裝置，棋盤四邊留白見 CSS） ----------
// 觸發：目前棋局是雙人模式（state.game.mode === 'two'）且粗指標
// （pointer: coarse）。切換模式下拉會直接以新模式開新局（見下方
// mode change handler），startNewGame() 內的 refresh() 隨即同步
// 進出滿版；重新整理後存檔是雙人模式時，第一次 refresh() 就直接
// 進入滿版。
// 面板內容是把既有控制節點搬進 #control-panel（不複製按鈕，事件與
// 狀態原樣保留），離開滿版時依 placeholder 註解節點原位還原。
// 桌面滑鼠（fine pointer）與人機模式完全不搬動、版面不變；
// CSS 亦把滿版樣式全包在 @media (pointer: coarse) 內雙重把關。
const coarsePointer = window.matchMedia('(pointer: coarse)');
// 面板內順序照象棋：教學列→五格（最上方，教學流程先用）→提示文字→
// 原面板控制（side-panel 整塊，含模式…記譜、匯入匯出、訊息、授權連結）。
// 狀態列在標題列，滿版時隱藏，回合由上下（橫向左右）回合橫幅顯示。
const panelNodes = [
  els.teachingBar,
  els.quickActions,
  els.hintOutput,
  els.sidePanel,
];
const panelPlaceholders = new Map(panelNodes.map((node) => {
  const placeholder = document.createComment('fullscreen-placeholder');
  node.parentNode.insertBefore(placeholder, node);
  return [node, placeholder];
}));
let controlsInPanel = false;
let panelOpen = false;

function setPanelOpen(open) {
  panelOpen = open;
  document.documentElement.classList.toggle('panel-open', open);
  els.panelFab.setAttribute('aria-expanded', String(open));
  els.panelFab.setAttribute('aria-label', open ? '關閉控制面板' : '開啟控制面板');
}

function syncFullscreenLayout() {
  const active = state.game.mode === 'two' && coarsePointer.matches;
  document.documentElement.classList.toggle('two-player-fullscreen', active);
  if (active && !controlsInPanel) {
    els.controlPanel.append(...panelNodes);
    controlsInPanel = true;
  } else if (!active && controlsInPanel) {
    for (const node of panelNodes) {
      const placeholder = panelPlaceholders.get(node);
      placeholder.parentNode.insertBefore(node, placeholder);
    }
    controlsInPanel = false;
    setPanelOpen(false);
  }
}

els.panelFab.addEventListener('click', () => setPanelOpen(!panelOpen));
// 點面板外收起；面板內操作（含教學提示流程）不自動收起，由使用者
// 自己收。FAB 本身的點擊已在上面切換，不在這裡重複處理。
document.addEventListener('click', (event) => {
  if (!panelOpen) return;
  if (els.controlPanel.contains(event.target) || els.panelFab.contains(event.target)) return;
  setPanelOpen(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && panelOpen) setPanelOpen(false);
});
// 接上／拔掉滑鼠等指標型態改變時，即時進出滿版。
coarsePointer.addEventListener?.('change', syncFullscreenLayout);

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
    teaching: state.game.teaching,
    flipped: state.game.flipped,
    cooldown: state.game.cooldown,
    started: state.game.started || game.moves.length > 0,
  });
  saveState(state);
}

function syncControlsFromSettings() {
  els.mode.value = state.settings.mode;
  els.playerColor.value = state.settings.playerColor;
  els.level.value = String(state.settings.level);
}

function pendingSettings() {
  return {
    mode: els.mode.value,
    playerColor: els.playerColor.value,
    level: Number(els.level.value),
  };
}

// Teaching value the checkbox should show for the pending settings, and
// the value a same-mode new game would use: the current game's choice
// (manual override kept), except a finished locked two-player game,
// where the checkbox sets the next game's preference without touching
// the finished game's locked value. A mode switch instead resets to
// the new mode's default; that happens in startNewGame({ modeSwitch }).
function pendingTeachingValue() {
  return teachingForNewGame(state, pendingSettings().mode, {
    over: game.status().over,
    pendingTeaching,
  });
}

function isHumanTurn() {
  if (game.status().over) return false;
  return state.game.mode === 'two' || game.turn() === state.game.playerColor;
}

function canRequestHint() {
  return teachingOn() && !thinking && !hintThinking && !animating
    && !game.status().over && isHumanTurn();
}

function cancelAiSearch() {
  const token = searchToken;
  if (token) token.cancelled = true;
  searchToken = null;
  thinking = false;
  // No token = no AI search of ours to cancel; never force-cancel whatever
  // search (e.g. a hint) happens to be active.
  if (token) engine.cancelCurrent(token);
}

function cancelHintSearch() {
  const token = hintToken;
  if (token) token.cancelled = true;
  hintToken = null;
  hintThinking = false;
  if (token) engine.cancelCurrent(token);
}

function clearTeach() {
  if (hintToken) cancelHintSearch();
  clearTeachingState(teach);
}

function currentDangers(full = false) {
  // No badges while the opponent piece is still sliding; they appear (and
  // flash once) after the animation ends.
  if (!teachingOn() || thinking || animating || teach.stage === 'trial' || !isHumanTurn()) return [];
  const key = positionId();
  if (dangersCache.key !== key) {
    // Cache the full list; the board shows the top two, candidate sorting
    // considers every danger.
    dangersCache = { key, value: detectDangers(game.fen(), game.turn(), { limit: Infinity }) };
  }
  return full ? dangersCache.value : dangersCache.value.slice(0, 2);
}

function trialCheckSquare() {
  if (teach.stage !== 'trial') return undefined;
  if (!teach.trialInCheck) return null;
  const opponent = game.turn() === 'w' ? 'b' : 'w';
  for (const row of game.board()) {
    for (const piece of row) {
      if (piece?.type === 'k' && piece.color === opponent) return piece.square;
    }
  }
  return null;
}

function renderTurnBanner(status) {
  const banner = turnBannerState({
    turn: game.turn(),
    inCheck: status.inCheck,
    over: status.over,
    winner: status.winner,
    flipped: state.game.flipped,
  });
  for (const [el, side] of [[els.turnBannerTop, banner.top], [els.turnBannerBottom, banner.bottom]]) {
    el.querySelector('.turn-text').textContent = side.text;
    el.classList.toggle('turn-active', side.active);
    el.classList.toggle('turn-waiting', !side.active);
    el.classList.toggle('turn-check', side.check);
    el.classList.toggle('turn-white', side.color === 'w');
    el.classList.toggle('turn-black', side.color === 'b');
  }
  // aria-live 只掛下方橫幅，朗讀內容永遠是目前回合／結果那句，
  // 不受上下方誰醒目影響。
  const liveSide = banner.top.active && !banner.bottom.active ? banner.top : banner.bottom;
  els.turnBannerBottom.setAttribute('aria-label', liveSide.text);
  // 頁面底色跟回合微變（CSS 只在雙人滿版時套用）。
  document.documentElement.dataset.turnTone = banner.tone;
}

function refresh(animation = null) {
  syncFullscreenLayout();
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
    // No suggestion arrow over the trial preview board (it belongs to the
    // real position and would point from the wrong squares); during a trial
    // the suggestion is shown as PV text only.
    hint: teach.stage === 'trial' ? null : teach.arrow,
    // Quota exhausted inside the hint flow: destination dots mean "this tap
    // really moves", so they get a distinct look from trial-preview dots.
    directMove: teach.stage !== 'idle' && trialLimiter.exhausted(positionId()),
    dangers,
    dangerFlash,
    // Candidate rings only in the candidates stage; during a trial they
    // could circle now-empty squares.
    candidateSquares: teach.stage === 'candidates'
      ? teach.candidates.map((candidate) => candidate.square)
      : [],
    trial: teach.trial,
    responseArrow: teach.responseArrow,
    animation,
    interactive: isHumanTurn() && !thinking && !animating && !pendingPromotion,
    checkSquareOverride: trialCheckSquare(),
  });

  els.status.textContent = thinking
    ? `電腦思考中（${LEVELS[state.game.level].label}）…`
    : hintThinking
      ? '正在計算提示…'
      : teach.stage === 'trial'
        ? '試走中，尚未走子'
        : status.text;
  // 滿版回合橫幅（非滿版時 CSS 隱藏）：上下方顏色跟隨棋盤翻轉，
  // 輪到的一方醒目、等待方淡化，被將軍與終局結果也在橫幅顯示。
  // 試走預覽中維持目前回合顯示，不另外切換文案。
  renderTurnBanner(status);
  els.teachingLabel.textContent = `教學：${teachingOn() ? '開' : '關'}`;
  els.teachingLabel.classList.toggle('teaching-off', !teachingOn());
  els.teachingStage.textContent = teachingStageText({
    stage: teach.stage,
    used: trialLimiter.usedCount(positionId()),
    limit: trialLimiter.limit,
    responseText: teach.responseText,
  });
  els.hintOutput.textContent = teach.stage === 'arrow' || teach.trialArrow ? teach.arrowText : '';
  renderMoveList();
  syncControlStates();
}

function renderMoveList() {
  const san = game.historySan();
  els.moveList.innerHTML = '';
  // FEN 匯入的局面沒有歷史：記譜從匯入點開始，編號沿用 FEN 的
  // fullmove；黑方先行時第一列只記黑步（… 表示白步在匯入前）。
  let index = 0;
  let moveNumber = game.initialFullmove;
  if (game.initialTurn === 'b' && san.length) {
    const li = document.createElement('li');
    li.value = moveNumber;
    li.textContent = `…　${san[0]}`;
    els.moveList.append(li);
    index = 1;
    moveNumber += 1;
  }
  for (let i = index; i < san.length; i += 2) {
    const li = document.createElement('li');
    li.value = moveNumber;
    li.textContent = san[i + 1] ? `${san[i]}　${san[i + 1]}` : san[i];
    els.moveList.append(li);
    moveNumber += 1;
  }
  els.moveList.scrollTop = els.moveList.scrollHeight;
}

function syncControlStates() {
  const pending = pendingSettings();
  // 執子／難度永遠顯示（照象棋），雙人模式也不隱藏。
  const locked = twoPlayerTeachingLocked(state.game);
  els.teachingEnabled.checked = pendingTeachingValue();
  els.teachingEnabled.disabled = animating
    || (locked && pending.mode === 'two' && !game.status().over);
  // Changing settings mid-animation would refresh() without the animation
  // and cut the sliding piece short; lock settings for its 400ms.
  els.mode.disabled = animating;
  els.playerColor.disabled = animating;
  els.level.disabled = animating;
  els.newGame.disabled = animating;
  els.flip.disabled = animating;

  // 模式與執子切換都立即生效，不再有 pending 提示註記（照象棋）。

  // Fixed slots: the five buttons never move or disappear, only enable and
  // disable, so a remembered finger position never turns into the opposite
  // action. "就走這步" is always slot 2, "取消提示" always slot 4, "悔棋"
  // always slot 5.
  const inTrial = teach.stage === 'trial';
  els.showHint.textContent = teach.stage === 'idle' ? '提示' : '看箭頭';
  els.showHint.disabled = animating || hintThinking
    || teach.stage === 'arrow'
    || (inTrial && teach.trialArrow)
    || (teach.stage === 'idle' && !canRequestHint());
  els.confirmTrial.disabled = !inTrial;
  els.retryTrial.disabled = !inTrial;
  els.cancelHint.disabled = teach.stage === 'idle';
  // 悔棋只看有無著法（照象棋）：試走中、思考中、動畫中都能按，
  // undoMove 會先取消搜尋／動畫／試走再退步，避免競態。
  els.undo.disabled = game.moves.length === 0;
  els.resign.disabled = game.status().over || game.moves.length === 0 || inTrial || animating;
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
  if (!isHumanTurn() || thinking || animating || pendingPromotion) return;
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
  // Exhaustion lives in the limiter keyed by position, so closing and
  // reopening the hint in the same turn cannot re-enter the trial flow.
  // Once exhausted, choosing a destination is a normal move again — the
  // quota must not refuse new destinations while tried ones commit.
  const action = destinationAction({
    stage: teach.stage,
    limiter: trialLimiter,
    positionId: positionId(),
    promotion: targets.some((move) => move.promotion),
  });
  if (action === 'promotion-trial' || action === 'promotion-move') {
    pendingPromotion = {
      from: selected,
      to: targets[0].to,
      color: game.turn(),
      trial: action === 'promotion-trial',
    };
    openPromotionDialog();
    refresh();
    return;
  }
  if (action === 'trial') enterTrial(targets[0]);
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
    // Keep candidates/PV: end only the trial so the user can still view the
    // arrow, and mark exhausted so the next two-tap move commits directly.
    if (hintToken) cancelHintSearch();
    // Only an in-progress trial falls back to its return stage; from the
    // arrow stage the arrow stays (stale returnStage must not demote it).
    teach.stage = stageAfterTrialQuotaExceeded(teach.stage, teach.returnStage);
    teach.trial = null;
    teach.trialArrow = false;
    teach.responseArrow = null;
    teach.responseText = '';
    teach.responseForUci = null;
    // No warning message to clean up later: the teaching bar derives the
    // exhausted-quota guidance from state on every refresh.
    refresh();
    return;
  }
  if (teach.stage !== 'trial') teach.returnStage = teach.stage;
  // Response searches do not set hintThinking; cancel by token presence.
  if (hintToken) cancelHintSearch();
  teach.trial = trialObject(move);
  // Keep the suggestion PV visible during the trial when it was already
  // shown (arrow stage, or "看箭頭" pressed during an earlier trial).
  teach.trialArrow = teach.trialArrow || teach.returnStage === 'arrow';
  teach.stage = 'trial';
  teach.responseArrow = null;
  teach.responseText = '';
  teach.responseForUci = null;
  teach.responseTriggers = [];
  selected = move.from;
  legalTargets = game.legalMoves(move.from);

  const uci = `${move.from}${move.to}${move.promotion || ''}`;
  const evaluation = evaluateTrial(game.fen(), uci, {
    initialFen: game.initialFen,
    moves: game.moves,
  });
  teach.trialFen = evaluation?.fen || null;
  teach.trialInCheck = evaluation?.inCheck === true;
  // Completing the last preview switches back to normal moves; the teaching
  // bar (試走 3/3 已用完…) and the destination-dot colour say so.
  refresh();
  if (evaluation?.triggers.length) {
    teach.responseTriggers = evaluation.triggers;
    teach.responseText = '對手可能這樣回…';
    refresh();
    requestResponseArrow(uci, evaluation);
  }
}

function exitTrial() {
  if (hintToken) cancelHintSearch();
  teach.stage = teach.returnStage;
  teach.trial = null;
  teach.trialArrow = false;
  teach.responseArrow = null;
  teach.responseText = '';
  teach.responseForUci = null;
  teach.responseTriggers = [];
  teach.trialFen = null;
  teach.trialInCheck = false;
}

async function requestResponseArrow(trialUci, evaluation) {
  const token = { cancelled: false };
  hintToken = token;
  teach.responseForUci = trialUci;
  const atPosition = positionId();
  const currentTrialUci = () => (teach.trial
    ? `${teach.trial.from}${teach.trial.to}${teach.trial.promotion || ''}`
    : null);
  const stillCurrent = () => isCurrentTrialResponse({
    token,
    currentToken: hintToken,
    stage: teach.stage,
    trialUci: currentTrialUci(),
    responseUci: trialUci,
    positionId: positionId(),
    atPosition,
  });
  try {
    const result = await engine.search({
      initialFen: game.initialFen,
      moves: [...game.moves, trialUci],
      hint: true,
      multipv: 1,
      searchTimeoutMs: 3000,
      token,
    });
    if (result.cancelled || !stillCurrent()) return;
    // Arrow must be legal and match a trigger; engine best is only a
    // preference among matching replies.
    const arrow = chooseResponseArrow(evaluation.fen, evaluation.triggers, result.move);
    if (arrow) {
      teach.responseArrow = arrow;
      teach.responseText = '對手可能這樣回';
    } else {
      teach.responseText = '對手回應計算失敗，可換一步試或直接走子';
    }
    refresh();
  } catch {
    if (!stillCurrent()) return;
    // Engine failed: still show a legal trigger-matching reply computed
    // locally; only fall back to the failure message when none matches.
    const arrow = chooseResponseArrow(evaluation.fen, evaluation.triggers, null);
    if (arrow) {
      teach.responseArrow = arrow;
      teach.responseText = '對手可能這樣回';
    } else {
      teach.responseText = '對手回應計算失敗，可換一步試或直接走子';
    }
    refresh();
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
  trialLimiter.clear();
  state.game.started = true;
  persist();
  const animation = byAi
    ? { from: move.from, to: move.to, piece: game.pieceAt(move.to) }
    : null;
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (animation && !reduced) {
    animating = true;
    if (animationTimer) clearTimeout(animationTimer);
    animationTimer = setTimeout(() => {
      animating = false;
      animationTimer = null;
      refresh();
    }, 400);
  }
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
  const pvParts = pvSan.split(/\s+/).filter(Boolean);
  teach.arrowText = `建議步：${pvParts[0] || pvSan}`
    + (pvParts.length > 1 ? `，後續變化：${pvParts.slice(1).join('、')}` : '');
  if (teach.stage === 'trial') {
    // Stay in the trial: show the suggestion as PV text for comparison
    // instead of cancelling the preview and drawing another piece's arrow
    // over it. The arrow itself appears after leaving the trial.
    teach.trialArrow = true;
    refresh();
    return;
  }
  teach.stage = 'arrow';
  teach.returnStage = 'arrow';
  teach.trialArrow = false;
  refresh();
}

async function requestHint() {
  // Closing the hint is always the fixed "取消提示" slot; this button never
  // doubles as a cancel action.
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
    const candidates = selectCandidates(result.candidates || [], game.fen(), currentDangers(true));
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

// Returns false when the user cancels the overwrite confirmation, so
// callers that triggered this from a control change can revert it.
function startNewGame({ modeSwitch = false } = {}) {
  const pending = pendingSettings();
  if (game.moves.length > 0 && !game.status().over) {
    const ok = confirm('目前棋局尚未結束，新局會覆蓋它。確定要開新局嗎？');
    if (!ok) return false;
  }
  cancelAiSearch();
  clearTeach();
  trialLimiter.clear();
  dangerFlashKey = '';
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  animating = false;
  if (animationTimer) clearTimeout(animationTimer);
  animationTimer = null;
  // 切換模式：教學回到新模式預設（人機開、雙人關），覆蓋手動設定；
  // 同模式開新局：保留手動設定。確認取消在上面已 return，什麼都不動。
  const teaching = teachingForNewGame(state, pending.mode, {
    modeSwitch,
    over: game.status().over,
    pendingTeaching,
  });
  if (pending.mode === 'two') state.twoTeaching = teaching;
  else state.teaching = teaching;
  pendingTeaching = null;
  game = new GameController();
  state.game = {
    initialFen: game.initialFen,
    moves: [],
    mode: pending.mode,
    playerColor: pending.playerColor,
    level: pending.level,
    teaching,
    flipped: (pending.mode === 'ai' && pending.playerColor === 'b') || state.settings.flipped,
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
  return true;
}

function undoMove() {
  if (game.moves.length === 0) return;
  // 照象棋：試走中、電腦思考中、動畫中都能悔棋，先取消一切進行中
  // 的搜尋／試走／動畫再退步，不留競態。
  cancelAiSearch();
  clearTeach();
  trialLimiter.clear();
  dangerFlashKey = '';
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  animating = false;
  if (animationTimer) clearTimeout(animationTimer);
  animationTimer = null;
  selected = null;
  legalTargets = [];
  game.undo(1);
  if (state.game.mode === 'ai') {
    // 退到輪到玩家為止；只剩電腦一步（玩家執黑）也照退，
    // 回到初始局面後由 maybeAiMove 重新啟動電腦，避免卡局。
    while (game.moves.length > 0 && game.turn() !== state.game.playerColor) {
      game.undo(1);
    }
  }
  state.game.cooldown = 0;
  setMessage('');
  persist();
  refresh();
  maybeAiMove();
}

function resignGame() {
  const color = state.game.mode === 'ai' ? state.game.playerColor : game.turn();
  const question = state.game.mode === 'ai'
    ? '確定要認輸嗎？'
    : `確定要讓${colorName(color)}認輸嗎？`;
  if (!confirm(question)) return;
  cancelAiSearch();
  clearTeach();
  game.resign(color);
  persist();
  refresh();
}

function exportFen() {
  els.fenText.value = game.fen();
  els.fenText.select();
  setMessage('已匯出目前局面 FEN。');
}

function importFen() {
  let fen;
  try {
    fen = normalizeFenInput(els.fenText.value);
  } catch (error) {
    // 非法 FEN 只顯示錯誤，現局完全不動。
    setMessage(error.message);
    return;
  }
  cancelAiSearch();
  clearTeach();
  trialLimiter.clear();
  dangerFlashKey = '';
  pendingPromotion = null;
  els.promotionDialog.hidden = true;
  animating = false;
  if (animationTimer) clearTimeout(animationTimer);
  animationTimer = null;
  selected = null;
  legalTargets = [];
  game = new GameController(fen);
  state.game = {
    initialFen: game.initialFen,
    moves: [],
    mode: state.game.mode,
    playerColor: state.game.playerColor,
    level: state.game.level,
    teaching: state.game.teaching,
    flipped: state.game.flipped,
    resigned: null,
    cooldown: 0,
    // 匯入局面尚無著法：雙人教學鎖定解除，可在走第一步前決定
    // （照象棋匯入 FEN 的處理）；走子後照常鎖定。
    started: false,
  };
  persist();
  refresh();
  setMessage('已匯入 FEN 局面。');
  // 人機模式匯入後輪到電腦就直接走。
  maybeAiMove();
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

els.newGame.addEventListener('click', () => startNewGame());
els.exportFen.addEventListener('click', exportFen);
els.importFen.addEventListener('click', importFen);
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
  // Keep the piece selected with its destination dots, whichever stage the
  // trial came from, so the next tap can directly try another destination.
  exitTrial();
  refresh();
});
els.cancelHint.addEventListener('click', () => {
  // One tap back to a clean idle state from any hint stage, trial included.
  clearTeach();
  selected = null;
  legalTargets = [];
  setMessage('');
  refresh();
});
els.flip.addEventListener('click', () => {
  if (animating) return;
  clearTeach();
  state.game.flipped = !state.game.flipped;
  updateSettings(state, { flipped: state.game.flipped });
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

els.mode.addEventListener('change', () => {
  const newMode = els.mode.value;
  const previousPendingTeaching = pendingTeaching;
  pendingTeaching = null;
  if (newMode === state.game.mode) {
    updateSettings(state, {
      mode: newMode,
      playerColor: els.playerColor.value,
    });
    persist();
    refresh();
    return;
  }
  // Switching mode applies right away by starting a new game in the new
  // mode (same as xiangqi); startNewGame() keeps its confirmation when
  // the current game is unfinished. Teaching resets to the new mode's
  // default (AI on, two-player off), overriding any manual choice.
  const started = startNewGame({ modeSwitch: true });
  if (!started) {
    // Cancelled: revert the dropdown, settings, and teaching choice to
    // the current game; nothing about the current game changes.
    pendingTeaching = previousPendingTeaching;
    els.mode.value = state.game.mode;
    updateSettings(state, {
      mode: state.game.mode,
      playerColor: els.playerColor.value,
    });
    persist();
    refresh();
    return;
  }
  updateSettings(state, {
    mode: newMode,
    playerColor: els.playerColor.value,
  });
  persist();
  refresh();
});

els.playerColor.addEventListener('change', () => {
  // 執子立即生效（照象棋）：中途換邊，棋盤跟著翻轉，
  // 輪到電腦就走；教學鎖定與目前棋局其他設定不變。
  const newColor = els.playerColor.value;
  pendingTeaching = null;
  cancelAiSearch();
  clearTeach();
  selected = null;
  legalTargets = [];
  state.game.playerColor = newColor;
  state.game.flipped = newColor === 'b';
  updateSettings(state, {
    mode: state.game.mode,
    playerColor: newColor,
    flipped: state.game.flipped,
  });
  persist();
  refresh();
  maybeAiMove();
});

els.level.addEventListener('change', () => {
  // The single remembered level: saved for next time and applied to the
  // current AI game right away (see storage.js).
  applyLevelChange(state, Number(els.level.value));
  persist();
  refresh();
});

els.teachingEnabled.addEventListener('change', () => {
  const pending = pendingSettings();
  const value = els.teachingEnabled.checked;
  // Where the choice lands (current game vs next game's preference) is
  // decided in storage.js; a different mode's preference never changes
  // the current game.
  const applied = applyTeachingChange(state, pending.mode, value, {
    over: game.status().over,
  });
  if (applied === 'next') pendingTeaching = value;
  if (applied === 'current') {
    pendingTeaching = null;
    clearTeach();
  }
  if (applied !== 'ignored') persist();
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

syncControlsFromSettings();
if (loadMessage) setMessage(loadMessage);
persist();
refresh();
maybeAiMove();

// ---------- PWA：Service Worker 註冊與安裝按鈕 ----------

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js').catch(() => {
      // 註冊失敗不影響對弈（例如本機 file:// 開啟）
    });
  });
}

let deferredInstall = null;
const installBtn = $('install-app');
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstall = event;
  installBtn.hidden = false;
});
installBtn.addEventListener('click', () => {
  if (!deferredInstall) return;
  const promptEvent = deferredInstall;
  deferredInstall = null;
  installBtn.hidden = true;
  void promptEvent.prompt();
});
window.addEventListener('appinstalled', () => {
  deferredInstall = null;
  installBtn.hidden = true;
});
