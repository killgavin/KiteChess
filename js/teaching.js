import { Chess } from '../vendor/chess.js';
import { parseUci } from './game.js';

// Teaching-mode prototype logic (spec: 2026-12-21 chess teaching mode).
// Pure functions over FEN so they can be unit-tested without the DOM.
// Danger judgement uses a SEE-style capture sequence (net material result),
// never mere "is attacked". SEE only models material exchanges on one square:
// it does not model check forcing a recapture, positional compensation, or
// sacrifices whose point is an attack elsewhere, so a correct sacrifice can
// still be marked if the opponent simply declines / the piece stays en prise.

export const PIECE_VALUES_CP = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
export const DANGER_NET_THRESHOLD_CP = 100;
export const CANDIDATE_WINDOW_CP = 100;
export const TRIAL_LIMIT_PER_TURN = 3;

const other = (color) => (color === 'w' ? 'b' : 'w');

// Return a FEN with the side to move replaced. The en-passant square is kept
// only when the new side to move is the one that could capture en passant.
export function fenWithTurn(fen, color) {
  const parts = fen.split(' ');
  parts[1] = color;
  const ep = parts[3];
  const epUsable = ep && ep !== '-'
    && ((color === 'b' && ep[1] === '3') || (color === 'w' && ep[1] === '6'));
  if (!epUsable) parts[3] = '-';
  return parts.join(' ');
}

function promotionBonus(move) {
  return move.promotion ? PIECE_VALUES_CP[move.promotion] - PIECE_VALUES_CP.p : 0;
}

// Legal captures landing on `square` by `color`, regardless of whose turn
// the FEN says it is. King captures (only possible in illegal positions
// created by flipping the turn) are excluded.
export function legalCapturesTo(fen, square, color) {
  let chess;
  try {
    chess = new Chess(fenWithTurn(fen, color));
  } catch {
    return [];
  }
  // Only generate moves for actual attackers of the square, not all moves.
  const captures = [];
  for (const attackerSquare of chess.attackers(square, color)) {
    for (const move of chess.moves({ square: attackerSquare, verbose: true })) {
      if (move.to === square && move.captured && move.captured !== 'k') captures.push(move);
    }
  }
  return captures;
}

// Net material gain (cp) for `attackerColor` from the best capture sequence
// on `square`, assuming optimal recaptures and that either side may stop.
// Returns null when there is no legal capture on the square.
export function seeCapture(fen, square, attackerColor, depth = 0, cache = new Map()) {
  // Depth cap: assume the side to recapture may stop, so no further gain.
  if (depth > 12) return 0;
  const key = `${fen}|${square}|${attackerColor}`;
  if (cache.has(key)) return cache.get(key);
  // Least-valuable attacker first: better SEE ordering and earlier pruning
  // of dominated lines via the cache.
  const captures = legalCapturesTo(fen, square, attackerColor)
    .sort((a, b) => PIECE_VALUES_CP[a.piece] - PIECE_VALUES_CP[b.piece]);
  if (!captures.length) { cache.set(key, null); return null; }
  let best = -Infinity;
  for (const capture of captures) {
    const chess = new Chess(fenWithTurn(fen, attackerColor));
    let move;
    try {
      move = chess.move({ from: capture.from, to: capture.to, promotion: capture.promotion });
    } catch {
      continue;
    }
    if (!move) continue;
    const gained = PIECE_VALUES_CP[capture.captured] + promotionBonus(capture);
    const recapture = seeCapture(chess.fen(), square, other(attackerColor), depth + 1, cache);
    const net = gained - Math.max(0, recapture ?? 0);
    if (net > best) best = net;
  }
  const result = best === -Infinity ? null : best;
  cache.set(key, result);
  return result;
}

function kingSquare(chess, color) {
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece?.type === 'k' && piece.color === color) return piece.square;
    }
  }
  return null;
}

// The opponent move that checkmates `color` on the next move, or null.
// Castling rights and en-passant are honoured via legal move generation on
// the turn-flipped position.
export function mateInOneThreat(fen, color) {
  const opponent = other(color);
  let chess;
  try {
    chess = new Chess(fenWithTurn(fen, opponent));
  } catch {
    return null;
  }
  for (const move of chess.moves({ verbose: true })) {
    if (move.captured === 'k') continue;
    try {
      if (!chess.move({ from: move.from, to: move.to, promotion: move.promotion })) continue;
    } catch {
      continue;
    }
    const mate = chess.inCheck() && chess.isCheckmate();
    chess.undo();
    if (mate) return move;
  }
  return null;
}

function isPromotionImminent(piece) {
  return piece.type === 'p'
    && ((piece.color === 'w' && piece.square[1] === '7')
      || (piece.color === 'b' && piece.square[1] === '2'));
}

// Danger marks for `color` (the side about to move / being taught).
// At most two, most severe first. Each entry: { square, type, severity, net, reason }.
// Reasons: 'mate-in-one' (marked on the king), 'net-loss', 'attacked-by-lower'.
// Pawns are not marked unless promotion is imminent (7th/2nd rank), in which
// case losing one is treated as severe. While in check nothing is marked:
// the check itself is already shown.
export function detectDangers(fen, color, { limit = 2 } = {}) {
  let chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  if (chess.turn() === color && chess.inCheck()) return [];
  const opponent = other(color);
  const dangers = [];

  const mate = mateInOneThreat(fen, color);
  if (mate) {
    const square = kingSquare(chess, color);
    if (square) {
      dangers.push({
        square, type: 'k', severity: 100000, net: null, reason: 'mate-in-one', threat: `${mate.from}${mate.to}`,
      });
    }
  }

  for (const row of chess.board()) {
    for (const piece of row) {
      if (!piece || piece.color !== color || piece.type === 'k') continue;
      const imminentPawn = isPromotionImminent(piece);
      if (piece.type === 'p' && !imminentPawn) continue;
      if (!chess.isAttacked(piece.square, opponent)) continue;
      const captures = legalCapturesTo(fen, piece.square, opponent);
      if (!captures.length) continue; // e.g. only pinned attackers
      const net = seeCapture(fen, piece.square, opponent);
      // King excluded: its SEE value is 0, but a king "attacking" a queen is
      // not a lower-value attacker in the teaching sense.
      const attackedByLower = (piece.type === 'q' || piece.type === 'r')
        && captures.some((capture) => capture.piece !== 'k'
          && PIECE_VALUES_CP[capture.piece] < PIECE_VALUES_CP[piece.type]);
      if ((net ?? -Infinity) < DANGER_NET_THRESHOLD_CP && !attackedByLower) continue;
      let severity = Math.max(net ?? 0, attackedByLower ? PIECE_VALUES_CP[piece.type] - 100 : 0);
      if (imminentPawn) severity = Math.max(severity, 500);
      dangers.push({
        square: piece.square,
        type: piece.type,
        severity,
        net,
        reason: (net ?? -Infinity) >= DANGER_NET_THRESHOLD_CP ? 'net-loss' : 'attacked-by-lower',
      });
    }
  }

  const bySquare = new Map();
  for (const danger of dangers) {
    const existing = bySquare.get(danger.square);
    if (!existing || danger.severity > existing.severity) bySquare.set(danger.square, danger);
  }
  return [...bySquare.values()]
    .sort((a, b) => b.severity - a.severity)
    .slice(0, limit);
}

function scoreCp(score) {
  if (!score) return 0;
  if (score.type === 'cp') return score.value;
  if (score.value > 0) return 100000 - (score.value - 1) * 1000;
  if (score.value < 0) return -100000 + (Math.abs(score.value) - 1) * 1000;
  return 0;
}

function candidateBoost(fen, move, dangers, sharedChess = null) {
  const chess = sharedChess || new Chess(fen);
  const mover = chess.turn();
  let applied;
  try {
    applied = chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  } catch {
    return null;
  }
  if (!applied) return null;
  try {
    return candidateBoostApplied(chess, move, dangers, mover, applied);
  } finally {
    if (sharedChess) chess.undo();
  }
}

function candidateBoostApplied(chess, move, dangers, mover, applied) {
  let boost = 0;
  const dangerSquares = dangers
    .filter((danger) => danger.reason !== 'mate-in-one')
    .map((danger) => danger.square);
  if (dangerSquares.includes(move.from)) boost += 3;
  if (dangerSquares.length) {
    // Cheap check only on the known danger squares (no mate scan / full
    // detectDangers rerun): a danger counts as resolved when the piece is
    // gone from that square or its net loss there dropped below threshold.
    const opponent = other(mover);
    for (const square of dangerSquares) {
      if (square === move.from) {
        // Escaping only counts if the destination is not itself a net loss
        // (unless the capture already compensates).
        const destNet = chess.isAttacked(move.to, opponent)
          ? seeCapture(chess.fen(), move.to, opponent)
          : null;
        const capturedValue = applied.captured ? PIECE_VALUES_CP[applied.captured] : 0;
        if ((destNet ?? -Infinity) >= DANGER_NET_THRESHOLD_CP + capturedValue) boost -= 3;
        continue;
      }
      const piece = chess.get(square);
      if (!piece || piece.color !== mover) { boost += 3; continue; }
      const net = chess.isAttacked(square, opponent)
        ? seeCapture(chess.fen(), square, opponent)
        : null;
      if ((net ?? -Infinity) < DANGER_NET_THRESHOLD_CP) boost += 3;
      else if (chess.attackers(square, mover).includes(move.to)) boost += 1;
    }
  }
  if (applied.captured) {
    const recapture = seeCapture(chess.fen(), move.to, other(mover));
    const net = PIECE_VALUES_CP[applied.captured] + promotionBonus(applied)
      - Math.max(0, recapture ?? 0);
    if (net >= DANGER_NET_THRESHOLD_CP) boost += 2;
  }
  if (chess.inCheck()) boost += chess.isCheckmate() ? 5 : 2;
  return boost;
}

// Pick 1-3 candidate pieces to circle from engine MultiPV candidates.
// Only moves within ~100cp of the best are eligible (never padded), one per
// starting square, no ranking shown. The best move's piece is always circled;
// remaining slots prefer understandable moves (resolves danger, wins material,
// gives check, defends a threatened piece) over pure positional moves.
export function selectCandidates(candidates, fen, dangers = []) {
  if (!candidates?.length) return [];
  let sharedChess = null;
  try { sharedChess = new Chess(fen); } catch { sharedChess = null; }
  const scored = candidates
    .map((candidate) => ({ ...candidate, cp: scoreCp(candidate.score) }))
    .sort((a, b) => b.cp - a.cp);
  const bestCp = scored[0].cp;
  const eligible = [];
  const seenFrom = new Set();
  for (const candidate of scored) {
    if (bestCp - candidate.cp > CANDIDATE_WINDOW_CP) continue;
    const parsed = parseUci(candidate.move);
    if (!parsed || seenFrom.has(parsed.from)) continue;
    const boost = candidateBoost(fen, parsed, dangers, sharedChess);
    if (boost === null) continue; // illegal candidate, never recommend
    seenFrom.add(parsed.from);
    eligible.push({ ...candidate, ...parsed, square: parsed.from, boost });
  }
  if (!eligible.length) return [];
  const [best, ...rest] = eligible;
  rest.sort((a, b) => (b.boost - a.boost) || (b.cp - a.cp));
  return [best, ...rest].slice(0, 3);
}

// Synchronous check of whether a trial move needs the opponent-response
// arrow. Triggers (any): opponent can checkmate next, the trial piece can be
// captured at a net loss, another big piece (>= minor) can be captured at a
// net loss, or the opponent can give check. No trigger never means "safe".
export function evaluateTrial(fen, uci, { initialFen = null, moves = null } = {}) {
  const parsed = parseUci(uci);
  if (!parsed) return null;
  let chess;
  let move;
  try {
    chess = new Chess(fen);
    move = chess.move(parsed);
  } catch {
    return null;
  }
  const mover = other(chess.turn());
  const opponent = chess.turn();
  if (!move) return null;
  const afterFen = chess.fen();
  if (chess.isCheckmate() || chess.isStalemate() || chess.isDraw()) {
    return { move, fen: afterFen, triggers: [], inCheck: chess.inCheck() };
  }
  // A bare FEN cannot see threefold repetition; when the caller supplies the
  // game history, replay it so a drawing trial move gets no response arrow.
  if (initialFen && Array.isArray(moves)) {
    try {
      const replay = new Chess(initialFen);
      let ok = true;
      for (const past of [...moves, uci]) {
        const parsedPast = parseUci(past);
        if (!parsedPast || !replay.move(parsedPast)) { ok = false; break; }
      }
      if (ok && (replay.isThreefoldRepetition() || replay.isDraw())) {
        return { move, fen: afterFen, triggers: [], inCheck: chess.inCheck() };
      }
    } catch { /* fall through to normal evaluation */ }
  }

  const triggers = [];
  let canMate = false;
  let canCheck = false;
  for (const reply of chess.moves({ verbose: true })) {
    if (reply.captured === 'k') continue;
    try {
      if (!chess.move({ from: reply.from, to: reply.to, promotion: reply.promotion })) continue;
    } catch {
      continue;
    }
    if (chess.inCheck()) {
      canCheck = true;
      if (chess.isCheckmate()) canMate = true;
    }
    chess.undo();
    if (canMate && canCheck) break;
  }
  if (canMate) triggers.push({ type: 'mate' });

  const trialPiece = chess.get(move.to);
  if (trialPiece && chess.isAttacked(move.to, opponent)) {
    const net = seeCapture(afterFen, move.to, opponent);
    if ((net ?? -Infinity) >= DANGER_NET_THRESHOLD_CP) {
      triggers.push({ type: 'trial-piece', square: move.to, net });
    }
  }
  // En passant: a double-stepped trial pawn can be captured on the square
  // behind it, which legalCapturesTo(move.to) never sees.
  if (move.flags?.includes('b')) {
    for (const reply of chess.moves({ verbose: true })) {
      if (!reply.flags?.includes('e')) continue;
      const capturedSquare = `${reply.to[0]}${move.to[1]}`;
      if (capturedSquare !== move.to) continue;
      const next = new Chess(afterFen);
      if (!next.move({ from: reply.from, to: reply.to })) continue;
      const recapture = seeCapture(next.fen(), reply.to, mover);
      const net = PIECE_VALUES_CP.p - Math.max(0, recapture ?? 0);
      if (net >= DANGER_NET_THRESHOLD_CP
        && !triggers.some((t) => t.type === 'trial-piece')) {
        triggers.push({ type: 'trial-piece', square: move.to, net, enPassant: true });
      }
    }
  }

  // Full list, not the UI's top-2 display truncation.
  for (const danger of detectDangers(afterFen, mover, { limit: Infinity })) {
    if (danger.square === move.to || danger.reason === 'mate-in-one') continue;
    if (PIECE_VALUES_CP[danger.type] < PIECE_VALUES_CP.n) continue;
    if ((danger.net ?? -Infinity) < DANGER_NET_THRESHOLD_CP) continue;
    triggers.push({ type: 'big-piece', square: danger.square, net: danger.net });
  }

  if (!canMate && canCheck) triggers.push({ type: 'check' });
  return { move, fen: afterFen, triggers, inCheck: chess.inCheck() };
}

// Pick the opponent-response arrow: it must be a legal reply that actually
// matches a trigger (mate / captures the threatened piece at a net loss /
// gives check). Prefer the engine's best move when it matches; otherwise the
// most severe matching legal reply. Returns null when nothing matches.
export function chooseResponseArrow(afterFen, triggers, engineUci = null) {
  if (!triggers?.length) return null;
  let chess;
  try { chess = new Chess(afterFen); } catch { return null; }
  const mover = other(chess.turn());
  const matching = [];
  for (const reply of chess.moves({ verbose: true })) {
    if (reply.captured === 'k') continue;
    try {
      if (!chess.move({ from: reply.from, to: reply.to, promotion: reply.promotion })) continue;
    } catch { continue; }
    const nextFen = chess.fen();
    const replyCheckFirst = chess.inCheck();
    const replyMate = replyCheckFirst && chess.isCheckmate();
    const replyCheck = replyCheckFirst;
    chess.undo();
    const capturedSquare = reply.flags?.includes('e')
      ? `${reply.to[0]}${reply.from[1]}`
      : reply.to;
    let severity = null;
    let type = null;
    for (const trigger of triggers) {
      if (trigger.type === 'mate' && replyMate) {
        severity = 100000; type = 'mate';
      } else if ((trigger.type === 'trial-piece' || trigger.type === 'big-piece')
        && reply.captured && capturedSquare === trigger.square) {
        const recapture = seeCapture(nextFen, reply.to, mover);
        const net = PIECE_VALUES_CP[reply.captured] + promotionBonus(reply)
          - Math.max(0, recapture ?? 0);
        if (net >= DANGER_NET_THRESHOLD_CP && net > (severity ?? -Infinity)) {
          severity = net; type = trigger.type;
        }
      } else if (trigger.type === 'check' && replyCheck && severity === null) {
        severity = 1; type = 'check';
      }
    }
    if (severity !== null) {
      matching.push({
        from: reply.from, to: reply.to, promotion: reply.promotion,
        uci: `${reply.from}${reply.to}${reply.promotion || ''}`,
        severity, type,
      });
    }
  }
  if (!matching.length) return null;
  const enginePick = engineUci ? matching.find((m) => m.uci === engineUci) : null;
  if (enginePick) return enginePick;
  return matching.sort((a, b) => b.severity - a.severity)[0];
}

// A response-arrow result is current only for the exact token, position and
// trial move (including promotion) that requested it.
export function isCurrentTrialResponse({ token, currentToken, stage, trialUci, responseUci, positionId, atPosition }) {
  return Boolean(token) && token === currentToken && !token.cancelled
    && stage === 'trial' && trialUci === responseUci && positionId === atPosition;
}

// Per-turn trial-preview limit: at most 3 distinct destinations per position.
// Re-previewing an already tried destination is free.
export class TrialLimiter {
  constructor(limit = TRIAL_LIMIT_PER_TURN) {
    this.limit = limit;
    this.byPosition = new Map();
  }

  tryUse(positionId, destination) {
    let used = this.byPosition.get(positionId);
    if (!used) {
      used = new Set();
      this.byPosition.set(positionId, used);
    }
    if (used.has(destination)) return { ok: true, repeat: true, used: used.size };
    if (used.size >= this.limit) return { ok: false, repeat: false, used: used.size };
    used.add(destination);
    return { ok: true, repeat: false, used: used.size };
  }

  canUse(positionId, destination) {
    const used = this.byPosition.get(positionId);
    return !used || used.has(destination) || used.size < this.limit;
  }

  usedCount(positionId) {
    return this.byPosition.get(positionId)?.size || 0;
  }

  // Quota exhaustion is a property of the limiter + position, independent of
  // the hint UI state: closing and reopening the hint must not reset it.
  exhausted(positionId) {
    return this.usedCount(positionId) >= this.limit;
  }

  clear() {
    this.byPosition.clear();
  }
}

export function createTeachingState() {
  return {
    stage: 'idle', // idle | candidates | trial | arrow
    candidates: [],
    arrow: null,
    arrowText: '',
    trial: null,
    returnStage: 'candidates',
    responseArrow: null,
    responseText: '',
    responseForUci: null,
    responseTriggers: [],
    trialFen: null,
    trialInCheck: false,
    trialArrow: false,
  };
}

// What choosing a destination means right now. Inside the hint flow with
// trial quota left it is a trial preview; once the quota is exhausted the
// hint flow is over for this turn and the same tap is a normal move (or a
// normal promotion choice), even for a destination never previewed and even
// after closing and reopening the hint. Gating on the stage alone instead
// would refuse every new destination forever while letting already-tried
// ones commit, which is backwards.
export function destinationAction({ stage, limiter, positionId, promotion = false }) {
  const inHintStage = stage === 'candidates' || stage === 'arrow' || stage === 'trial';
  const inHintFlow = inHintStage && !limiter.exhausted(positionId);
  if (promotion) return inHintFlow ? 'promotion-trial' : 'promotion-move';
  return inHintFlow ? 'trial' : 'move';
}

// Stage to show when a trial is refused for quota: only an in-progress trial
// falls back to its return stage; candidates/arrow keep their current stage
// (a stale returnStage must not demote the arrow back to circled pieces).
export function stageAfterTrialQuotaExceeded(currentStage, returnStage) {
  return currentStage === 'trial' ? returnStage : currentStage;
}

// Teaching-bar guidance text, derived purely from the current stage and
// trial quota so it can never go stale: leaving the trial, closing the hint
// or moving to the next turn recomputes it instead of leaving a warning
// behind. The quota is always visible inside the hint flow, and once it is
// exhausted the text says the next destination tap is a real move.
export function teachingStageText({ stage, used = 0, limit = TRIAL_LIMIT_PER_TURN, responseText = '' }) {
  if (stage === 'idle') return '';
  const quota = `試走 ${used}/${limit}`;
  const exhausted = used >= limit;
  if (stage === 'trial') {
    const lead = responseText || '未發現立即威脅，可就走這步或換一步試';
    return exhausted
      ? `${lead}・${quota} 已用完，點其他目的地直接走子`
      : `${lead}・${quota}`;
  }
  if (exhausted) return `${quota} 已用完，點目的地直接走子`;
  if (stage === 'arrow') return `點目的地可試走（不會真的走）・${quota}`;
  return `點一隻棋子，再點目的地試走（不會真的走）・${quota}`;
}

export function clearTeachingState(state) {
  Object.assign(state, createTeachingState());
  return state;
}
