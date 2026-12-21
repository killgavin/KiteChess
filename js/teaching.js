import { Chess } from '../vendor/chess.js';
import { parseUci } from './game.js';

// Teaching-mode prototype logic (spec: 2026-12-21 chess teaching mode).
// Pure functions over FEN so they can be unit-tested without the DOM.
// Danger judgement uses a SEE-style capture sequence (net material result),
// never mere "is attacked", so correct sacrifices / equal exchanges do not
// get flagged as hanging pieces.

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
  return chess.moves({ verbose: true })
    .filter((move) => move.to === square && move.captured && move.captured !== 'k');
}

// Net material gain (cp) for `attackerColor` from the best capture sequence
// on `square`, assuming optimal recaptures and that either side may stop.
// Returns null when there is no legal capture on the square.
export function seeCapture(fen, square, attackerColor, depth = 0) {
  if (depth > 12) return null;
  const captures = legalCapturesTo(fen, square, attackerColor);
  if (!captures.length) return null;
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
    const recapture = seeCapture(chess.fen(), square, other(attackerColor), depth + 1);
    const net = gained - Math.max(0, recapture ?? 0);
    if (net > best) best = net;
  }
  return best === -Infinity ? null : best;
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
    const next = new Chess(fenWithTurn(fen, opponent));
    try {
      if (!next.move({ from: move.from, to: move.to, promotion: move.promotion })) continue;
    } catch {
      continue;
    }
    if (next.isCheckmate()) return move;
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
export function detectDangers(fen, color) {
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
      const attackedByLower = (piece.type === 'q' || piece.type === 'r')
        && captures.some((capture) => PIECE_VALUES_CP[capture.piece] < PIECE_VALUES_CP[piece.type]);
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
    .slice(0, 2);
}

function scoreCp(score) {
  if (!score) return 0;
  if (score.type === 'cp') return score.value;
  if (score.value > 0) return 100000 - (score.value - 1) * 1000;
  if (score.value < 0) return -100000 + (Math.abs(score.value) - 1) * 1000;
  return 0;
}

function candidateBoost(fen, move, dangers) {
  const chess = new Chess(fen);
  const mover = chess.turn();
  let applied;
  try {
    applied = chess.move({ from: move.from, to: move.to, promotion: move.promotion });
  } catch {
    return null;
  }
  if (!applied) return null;
  let boost = 0;
  const dangerSquares = dangers
    .filter((danger) => danger.reason !== 'mate-in-one')
    .map((danger) => danger.square);
  if (dangerSquares.includes(move.from)) boost += 3;
  if (dangerSquares.length) {
    const remaining = new Set(
      detectDangers(chess.fen(), mover)
        .filter((danger) => danger.reason !== 'mate-in-one' && (danger.net ?? 0) >= DANGER_NET_THRESHOLD_CP)
        .map((danger) => danger.square),
    );
    if (dangerSquares.some((square) => square !== move.from && !remaining.has(square))) boost += 3;
    if (dangerSquares.some((square) => chess.attackers(square, mover).includes(move.to))) boost += 1;
  }
  if (applied.captured) {
    const recapture = seeCapture(chess.fen(), move.to, other(mover));
    const net = PIECE_VALUES_CP[applied.captured] + promotionBonus(applied)
      - Math.max(0, recapture ?? 0);
    if (net >= DANGER_NET_THRESHOLD_CP) boost += 2;
  }
  if (chess.isCheckmate()) boost += 5;
  else if (chess.inCheck()) boost += 2;
  return boost;
}

// Pick 1-3 candidate pieces to circle from engine MultiPV candidates.
// Only moves within ~100cp of the best are eligible (never padded), one per
// starting square, no ranking shown. The best move's piece is always circled;
// remaining slots prefer understandable moves (resolves danger, wins material,
// gives check, defends a threatened piece) over pure positional moves.
export function selectCandidates(candidates, fen, dangers = []) {
  if (!candidates?.length) return [];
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
    const boost = candidateBoost(fen, parsed, dangers);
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
export function evaluateTrial(fen, uci) {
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
    return { move, fen: afterFen, triggers: [] };
  }

  const triggers = [];
  let canMate = false;
  let canCheck = false;
  for (const reply of chess.moves({ verbose: true })) {
    if (reply.captured === 'k') continue;
    const next = new Chess(afterFen);
    try {
      if (!next.move({ from: reply.from, to: reply.to, promotion: reply.promotion })) continue;
    } catch {
      continue;
    }
    if (next.isCheckmate()) canMate = true;
    else if (next.inCheck()) canCheck = true;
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

  for (const danger of detectDangers(afterFen, mover)) {
    if (danger.square === move.to || danger.reason === 'mate-in-one') continue;
    if (PIECE_VALUES_CP[danger.type] < PIECE_VALUES_CP.n) continue;
    if ((danger.net ?? -Infinity) < DANGER_NET_THRESHOLD_CP) continue;
    triggers.push({ type: 'big-piece', square: danger.square, net: danger.net });
  }

  if (!canMate && canCheck) triggers.push({ type: 'check' });
  return { move, fen: afterFen, triggers };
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

  usedCount(positionId) {
    return this.byPosition.get(positionId)?.size || 0;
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
    trialArrow: false,
  };
}

export function clearTeachingState(state) {
  Object.assign(state, createTeachingState());
  return state;
}
