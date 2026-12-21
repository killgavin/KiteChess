import { Chess } from '../vendor/chess.js';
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

export class GameController {
  constructor(initialFen = START_FEN, moves = []) {
    this.initialFen = initialFen || START_FEN;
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
