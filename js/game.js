import { Chess, validateFen } from '../vendor/chess.js';
import { START_FEN } from './storage.js';

export { START_FEN };

export function parseUci(uci) {
  if (typeof uci !== 'string') return null;
  const m = uci.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
  if (!m) return null;
  return { from: m[1], to: m[2], promotion: m[3] };
}

export function moveToUci(move) {
  return `${move.from}${move.to}${move.promotion || ''}`;
}

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const INITIAL_COUNTS = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };

// Validate and normalize user-pasted FEN for import. Accepts the
// standard six fields, and also the common four/five-field shorthand
// (halfmove/fullmove omitted). Castling rights or an en-passant square
// that do not match the pieces are dropped rather than rejected, the
// way chess GUIs tolerate hand-typed FEN. Truly illegal positions
// (missing/extra kings, pawns on edge rows, adjacent kings, the side
// not to move in check) throw a Chinese error and change nothing.
export function normalizeFenInput(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) throw new Error('請先貼上 FEN。');
  if (text.length > 1000) throw new Error('FEN 輸入過長，請確認貼上的內容。');
  const tokens = text.split(/\s+/);
  if (tokens.length === 4) tokens.push('0', '1');
  else if (tokens.length === 5) tokens.push('1');
  if (tokens.length !== 6) {
    throw new Error('FEN 格式不正確：需要棋盤、行棋方、入堡權、吃過路兵格等欄位。');
  }
  const checked = validateFen(tokens.join(' '));
  if (!checked.ok) throw new Error(`FEN 不合法：${checked.error.replace(/^Invalid FEN: /, '')}`);

  const chess = new Chess(tokens.join(' '));
  const pieceAt = (square) => chess.get(square);
  const kingSquare = {};
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece?.type === 'k') kingSquare[piece.color] = piece.square;
    }
  }
  const fileDist = Math.abs(kingSquare.w.charCodeAt(0) - kingSquare.b.charCodeAt(0));
  const rankDist = Math.abs(Number(kingSquare.w[1]) - Number(kingSquare.b[1]));
  if (fileDist <= 1 && rankDist <= 1) throw new Error('FEN 不合法：雙方國王不能相鄰。');

  // The side not to move may not be in check (the previous move would
  // have left its own king capturable).
  const flipped = tokens.slice();
  flipped[1] = tokens[1] === 'w' ? 'b' : 'w';
  flipped[3] = '-';
  if (new Chess(flipped.join(' ')).inCheck()) {
    throw new Error('FEN 不合法：非行棋方不能處於被將軍狀態。');
  }

  // Drop castling rights whose king/rook are not on their home squares.
  const castleHome = {
    K: ['e1', 'w', 'h1'], Q: ['e1', 'w', 'a1'],
    k: ['e8', 'b', 'h8'], q: ['e8', 'b', 'a8'],
  };
  let castling = '';
  for (const right of tokens[2] === '-' ? '' : tokens[2]) {
    const [kingSq, color, rookSq] = castleHome[right] || [];
    if (pieceAt(kingSq)?.type === 'k' && pieceAt(kingSq)?.color === color
      && pieceAt(rookSq)?.type === 'r' && pieceAt(rookSq)?.color === color
      && !castling.includes(right)) {
      castling += right;
    }
  }
  tokens[2] = castling || '-';

  // Drop an en-passant square with no pawn that just double-stepped.
  if (tokens[3] !== '-') {
    const file = tokens[3][0];
    const pawnRank = tokens[1] === 'w' ? '5' : '4';
    const pawnColor = tokens[1] === 'w' ? 'b' : 'w';
    const pawn = pieceAt(`${file}${pawnRank}`);
    if (pawn?.type !== 'p' || pawn.color !== pawnColor || pieceAt(tokens[3])) {
      tokens[3] = '-';
    }
  }
  return new Chess(tokens.join(' ')).fen();
}

export class GameController {
  constructor(initialFen = START_FEN, moves = []) {
    this.initialFen = initialFen || START_FEN;
    const fenTokens = this.initialFen.trim().split(/\s+/);
    this.initialTurn = fenTokens[1] === 'b' ? 'b' : 'w';
    const fullmove = Number.parseInt(fenTokens[5], 10);
    this.initialFullmove = Number.isInteger(fullmove) && fullmove > 0 ? fullmove : 1;
    this.chess = new Chess(this.initialFen);
    this.moves = [];
    for (const uci of moves) {
      const parsed = parseUci(uci);
      if (!parsed) throw new Error(`invalid saved move: ${uci}`);
      const move = this.chess.move(parsed);
      if (!move) throw new Error(`illegal saved move: ${uci}`);
      this.moves.push(moveToUci(move));
    }
    this.resigned = null;
  }

  static fromSaved(saved) {
    const game = new GameController(saved.initialFen, saved.moves);
    game.resigned = saved.resigned || null;
    return game;
  }

  fen() {
    return this.chess.fen();
  }

  turn() {
    return this.chess.turn();
  }

  board() {
    return this.chess.board();
  }

  pieceAt(square) {
    return this.chess.get(square) || null;
  }

  legalMoves(square) {
    if (this.resigned) return [];
    return this.chess.moves({ square, verbose: true });
  }

  allLegalMoves() {
    if (this.resigned) return [];
    return this.chess.moves({ verbose: true });
  }

  isLegalUci(uci) {
    const parsed = parseUci(uci);
    if (!parsed || this.resigned) return false;
    return this.allLegalMoves().some(
      (m) => m.from === parsed.from && m.to === parsed.to && (m.promotion || undefined) === parsed.promotion,
    );
  }

  move(input) {
    if (this.resigned) return null;
    const parsed = typeof input === 'string' ? parseUci(input) : input;
    if (!parsed) return null;
    try {
      const move = this.chess.move(parsed);
      if (!move) return null;
      this.moves.push(moveToUci(move));
      return move;
    } catch {
      return null;
    }
  }

  undo(count = 1) {
    const undone = [];
    for (let i = 0; i < count && this.moves.length; i += 1) {
      const move = this.chess.undo();
      if (!move) break;
      this.moves.pop();
      undone.push(move);
    }
    if (undone.length) this.resigned = null;
    return undone;
  }

  resign(color) {
    if (color !== 'w' && color !== 'b') return false;
    if (this.status().over) return false;
    this.resigned = color;
    return true;
  }

  historySan() {
    return this.chess.history();
  }

  lastMove() {
    const history = this.chess.history({ verbose: true });
    return history.length ? history[history.length - 1] : null;
  }

  status() {
    const turn = this.turn();
    const inCheck = this.chess.inCheck();
    if (this.resigned) {
      return {
        over: true,
        turn,
        inCheck,
        winner: this.resigned === 'w' ? 'b' : 'w',
        reason: 'resign',
        text: this.resigned === 'w' ? '白方認輸，黑方獲勝' : '黑方認輸，白方獲勝',
      };
    }
    if (this.chess.isCheckmate()) {
      const winner = turn === 'w' ? 'b' : 'w';
      return {
        over: true,
        turn,
        inCheck,
        winner,
        reason: 'checkmate',
        text: winner === 'w' ? '將死，白方獲勝' : '將死，黑方獲勝',
      };
    }
    if (this.chess.isStalemate()) {
      return { over: true, turn, inCheck, winner: null, reason: 'stalemate', text: '逼和，和棋' };
    }
    if (this.chess.isThreefoldRepetition()) {
      return { over: true, turn, inCheck, winner: null, reason: 'threefold', text: '三次重複局面，和棋' };
    }
    if (this.chess.isDrawByFiftyMoves()) {
      return { over: true, turn, inCheck, winner: null, reason: 'fifty', text: '五十步規則，和棋' };
    }
    if (this.chess.isInsufficientMaterial()) {
      return { over: true, turn, inCheck, winner: null, reason: 'material', text: '子力不足將死，和棋' };
    }
    if (this.chess.isDraw()) {
      return { over: true, turn, inCheck, winner: null, reason: 'draw', text: '和棋' };
    }
    return {
      over: false,
      turn,
      inCheck,
      winner: null,
      reason: null,
      text: `${turn === 'w' ? '白方' : '黑方'}回合${inCheck ? '，被將軍' : ''}`,
    };
  }

  captured() {
    const counts = { w: {}, b: {} };
    for (const row of this.board()) {
      for (const piece of row) {
        if (!piece) continue;
        counts[piece.color][piece.type] = (counts[piece.color][piece.type] || 0) + 1;
      }
    }
    const capturedByWhite = [];
    const capturedByBlack = [];
    for (const type of ['q', 'r', 'b', 'n', 'p']) {
      const missingBlack = Math.max(0, INITIAL_COUNTS[type] - (counts.b[type] || 0));
      const missingWhite = Math.max(0, INITIAL_COUNTS[type] - (counts.w[type] || 0));
      for (let i = 0; i < missingBlack; i += 1) capturedByWhite.push({ type, color: 'b' });
      for (let i = 0; i < missingWhite; i += 1) capturedByBlack.push({ type, color: 'w' });
    }
    const material = (color) => Object.entries(counts[color]).reduce(
      (sum, [type, count]) => sum + PIECE_VALUES[type] * count,
      0,
    );
    return {
      byWhite: capturedByWhite,
      byBlack: capturedByBlack,
      diff: material('w') - material('b'),
    };
  }

  serialize(extra = {}) {
    return {
      initialFen: this.initialFen,
      moves: [...this.moves],
      resigned: this.resigned,
      ...extra,
    };
  }
}

export function pvToSan(initialFen, moves, pv) {
  try {
    const chess = new Chess(initialFen || START_FEN);
    for (const uci of moves || []) {
      const parsed = parseUci(uci);
      if (!parsed || !chess.move(parsed)) return pv.join(' ');
    }
    const san = [];
    for (const uci of pv || []) {
      const parsed = parseUci(uci);
      if (!parsed) break;
      const move = chess.move(parsed);
      if (!move) break;
      san.push(move.san);
    }
    return san.length ? san.join(' ') : (pv || []).join(' ');
  } catch {
    return (pv || []).join(' ');
  }
}
