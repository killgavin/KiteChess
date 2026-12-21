const FILES = 'abcdefgh';

export function squareToCoords(square, flipped = false) {
  const file = FILES.indexOf(square[0]);
  const rank = Number(square[1]);
  if (file < 0 || rank < 1 || rank > 8) throw new Error(`invalid square: ${square}`);
  return flipped
    ? { file, rank, row: rank - 1, col: 7 - file }
    : { file, rank, row: 8 - rank, col: file };
}

export function coordsToSquare(row, col, flipped = false) {
  if (row < 0 || row > 7 || col < 0 || col > 7) return null;
  const file = flipped ? 7 - col : col;
  const rank = flipped ? row + 1 : 8 - row;
  return `${FILES[file]}${rank}`;
}

export function orderedSquares(flipped = false) {
  const squares = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) squares.push(coordsToSquare(row, col, flipped));
  }
  return squares;
}

export function pieceImage(piece) {
  const shade = piece.color === 'w' ? 'l' : 'd';
  return `assets/pieces/Chess_${piece.type}${shade}t45.svg`;
}

const PIECE_NAMES = { k: '王', q: '后', r: '車', b: '象', n: '馬', p: '兵' };

export class BoardView {
  constructor(root, onSquare) {
    this.root = root;
    this.onSquare = onSquare;
    this.animationTimer = null;
  }

  render({
    game,
    flipped = false,
    selected = null,
    legalTargets = [],
    lastMove = null,
    hint = null,
    dangers = [],
    dangerFlash = false,
    candidateSquares = [],
    directMove = false,
    trial = null,
    responseArrow = null,
    animation = null,
    interactive = true,
    checkSquareOverride = undefined,
  }) {
    const dangerBySquare = new Map(dangers.map((danger) => [danger.square, danger]));
    const candidateSet = new Set(candidateSquares);
    if (this.animationTimer) clearTimeout(this.animationTimer);
    const legalBySquare = new Map(legalTargets.map((move) => [move.to, move]));
    const status = game.status();
    // Trial preview passes an explicit override (king square or null) so the
    // check mark follows the previewed position, not the real game.
    let checkSquare = checkSquareOverride;
    if (checkSquareOverride === undefined) {
      checkSquare = null;
      if (status.inCheck) {
      for (const row of game.board()) {
        for (const piece of row) {
          if (piece?.type === 'k' && piece.color === status.turn) checkSquare = piece.square;
        }
      }
      }
    }

    this.root.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'board-wrap';
    const board = document.createElement('div');
    board.className = 'board';
    board.setAttribute('role', 'grid');
    board.setAttribute('aria-label', '西洋棋棋盤');

    for (const square of orderedSquares(flipped)) {
      const { row, col } = squareToCoords(square, flipped);
      // Trial preview: the piece is shown on its destination (translucent,
      // dashed frame) and removed from its origin; castling rook and the
      // en-passant captured pawn are adjusted too. The real game is untouched.
      let piece = game.pieceAt(square);
      if (trial) {
        if (square === trial.from || square === trial.capturedSquare || square === trial.rookFrom) piece = null;
        else if (square === trial.to) piece = trial.piece;
        else if (square === trial.rookTo) piece = trial.rookPiece;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `square ${(row + col) % 2 === 0 ? 'light' : 'dark'}`;
      button.dataset.square = square;
      button.disabled = !interactive;
      if (square === selected) button.classList.add('selected');
      if (lastMove?.from === square) button.classList.add('last-from');
      if (lastMove?.to === square) button.classList.add('last-to');
      if (square === checkSquare) button.classList.add('in-check');
      if (candidateSet.has(square)) button.classList.add('candidate-piece');
      if (trial?.from === square) button.classList.add('trial-from');
      if (trial?.to === square) button.classList.add('trial-to');
      const legal = legalBySquare.get(square);
      if (legal) {
        button.classList.add(legal.captured ? 'legal-capture' : 'legal-move');
        // Trial quota exhausted: tapping a dot really moves, so the dots
        // must not look like trial-preview dots.
        if (directMove) button.classList.add('direct-move');
      }
      button.setAttribute(
        'aria-label',
        `${square}${piece ? `，${piece.color === 'w' ? '白' : '黑'}${PIECE_NAMES[piece.type]}` : '，空格'}`,
      );
      button.addEventListener('click', () => this.onSquare(square));

      if (col === 0) {
        const rank = document.createElement('span');
        rank.className = 'coord coord-rank';
        rank.textContent = square[1];
        button.append(rank);
      }
      if (row === 7) {
        const file = document.createElement('span');
        file.className = 'coord coord-file';
        file.textContent = square[0];
        button.append(file);
      }
      if (piece) {
        const img = document.createElement('img');
        img.className = 'piece';
        if (trial && (square === trial.to || square === trial.rookTo)) img.classList.add('trial-piece');
        img.src = pieceImage(piece);
        img.alt = '';
        img.draggable = false;
        if (animation?.to === square) img.classList.add('piece-hidden-for-animation');
        button.append(img);
      }
      if (candidateSet.has(square)) {
        const ring = document.createElement('span');
        ring.className = 'candidate-ring';
        ring.setAttribute('aria-hidden', 'true');
        button.append(ring);
      }
      const danger = dangerBySquare.get(square);
      if (danger) {
        // Shape + colour double marking: a triangular "!" badge, not colour alone.
        const badge = document.createElement('span');
        badge.className = `danger-badge${dangerFlash ? ' danger-flash' : ''}`;
        badge.textContent = '!';
        badge.setAttribute('aria-hidden', 'true');
        button.append(badge);
        button.setAttribute('aria-label', `${button.getAttribute('aria-label')}，有危險`);
      }
      board.append(button);
    }

    wrap.append(board);
    if (hint?.from && hint?.to) wrap.append(this.createArrow(hint.from, hint.to, flipped, 'hint-arrow', 'hint-arrow-head'));
    if (responseArrow?.from && responseArrow?.to) {
      wrap.append(this.createArrow(responseArrow.from, responseArrow.to, flipped, 'response-arrow', 'response-arrow-head'));
    }
    this.root.append(wrap);

    if (animation?.from && animation?.to && animation.piece) {
      this.animatePiece(wrap, animation, flipped);
    }
  }

  createArrow(from, to, flipped, className = 'hint-arrow', markerId = 'hint-arrow-head') {
    const a = squareToCoords(from, flipped);
    const b = squareToCoords(to, flipped);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('hint-arrow', className);
    svg.setAttribute('viewBox', '0 0 8 8');
    svg.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
    marker.setAttribute('id', markerId);
    marker.setAttribute('markerWidth', '0.42');
    marker.setAttribute('markerHeight', '0.42');
    marker.setAttribute('refX', '0.32');
    marker.setAttribute('refY', '0.21');
    marker.setAttribute('orient', 'auto');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M0,0 L0.42,0.21 L0,0.42 Z');
    path.setAttribute('fill', 'currentColor');
    marker.append(path);
    defs.append(marker);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(a.col + 0.5));
    line.setAttribute('y1', String(a.row + 0.5));
    line.setAttribute('x2', String(b.col + 0.5));
    line.setAttribute('y2', String(b.row + 0.5));
    line.setAttribute('marker-end', `url(#${markerId})`);
    svg.append(defs, line);
    return svg;
  }

  animatePiece(wrap, animation, flipped) {
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const destination = wrap.querySelector(`[data-square="${animation.to}"] .piece`);
    if (reduced) {
      destination?.classList.remove('piece-hidden-for-animation');
      return;
    }
    const from = squareToCoords(animation.from, flipped);
    const to = squareToCoords(animation.to, flipped);
    const ghost = document.createElement('img');
    ghost.className = 'piece piece-ghost';
    ghost.src = pieceImage(animation.piece);
    ghost.alt = '';
    ghost.draggable = false;
    ghost.style.left = `${from.col * 12.5}%`;
    ghost.style.top = `${from.row * 12.5}%`;
    wrap.append(ghost);
    requestAnimationFrame(() => {
      ghost.style.transform = `translate(${(to.col - from.col) * 100}%, ${(to.row - from.row) * 100}%)`;
    });
    this.animationTimer = setTimeout(() => {
      ghost.remove();
      destination?.classList.remove('piece-hidden-for-animation');
    }, 400);
  }
}
