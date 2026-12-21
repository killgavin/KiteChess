import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TrialLimiter,
  chooseResponseArrow,
  clearTeachingState,
  createTeachingState,
  destinationAction,
  detectDangers,
  evaluateTrial,
  isCurrentTrialResponse,
  seeCapture,
  selectCandidates,
  stageAfterTrialQuotaExceeded,
  teachingStageText,
} from '../js/teaching.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('SEE: protected equal exchange is not a danger', () => {
  // White knight d4 attacked by black knight e6, protected by pawn c3:
  // Nxd4 cxd4 is an even trade, net 0.
  const fen = '4k3/8/4n3/8/3N4/2P5/8/4K3 w - - 0 1';
  assert.equal(seeCapture(fen, 'd4', 'b'), 0);
  assert.deepEqual(detectDangers(fen, 'w'), []);
});

test('SEE: hanging knight is flagged', () => {
  const fen = '4k3/8/4n3/8/3N4/8/8/4K3 w - - 0 1';
  assert.equal(seeCapture(fen, 'd4', 'b'), 300);
  const dangers = detectDangers(fen, 'w');
  assert.equal(dangers.length, 1);
  assert.equal(dangers[0].square, 'd4');
  assert.equal(dangers[0].reason, 'net-loss');
});

test('queen attacked by a pawn is flagged even when protected', () => {
  // Qd4 attacked by pawn e5, protected by pawn c3: exd4 cxd4 still nets 800.
  const fen = '4k3/8/8/4p3/3Q4/2P5/8/4K3 w - - 0 1';
  const dangers = detectDangers(fen, 'w');
  assert.equal(dangers.length, 1);
  assert.equal(dangers[0].square, 'd4');
  assert.equal(dangers[0].net, 800);
});

test('pawns are not flagged unless promotion is imminent', () => {
  // Pawn e4 attacked by pawn d5, undefended: not flagged.
  const quiet = '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1';
  assert.deepEqual(detectDangers(quiet, 'w'), []);
  // Pawn a7 attacked by rook a8, undefended: flagged (promotion imminent).
  const imminent = 'r3k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  const dangers = detectDangers(imminent, 'w');
  assert.equal(dangers.length, 1);
  assert.equal(dangers[0].square, 'a7');
});

test('mate-in-one threat marks the king, most severe first, max two', () => {
  // Black queen e2 + knight f4 threaten Qxg2#; white knight a3 also hangs
  // to pawn b4. Mate threat must come first.
  const fen = '6k1/8/8/8/1p3n2/N7/4qPPP/6K1 w - - 0 1';
  const dangers = detectDangers(fen, 'w');
  assert.ok(dangers.length >= 1 && dangers.length <= 2);
  assert.equal(dangers[0].reason, 'mate-in-one');
  assert.equal(dangers[0].square, 'g1');
});

test('no danger marks while in check', () => {
  // White in check from queen e2; knight a3 also hangs but must not repeat.
  const fen = '4k3/8/8/8/1p6/N7/4q3/4K3 w - - 0 1';
  assert.deepEqual(detectDangers(fen, 'w'), []);
});

test('pinned attacker does not create a false danger', () => {
  // Black knight e6 attacks Nd4 but is pinned to the king by bishop b3? Use
  // rook pin: black rook e6 pinned by white rook e1 against king e8, white
  // knight d4 attacked by the rook along the rank? Rook e6 attacks d6/e-file,
  // not d4. Instead: black bishop d5 pinned by rook d1 vs king d8 attacks
  // knight e4; capturing would expose the king, so no danger.
  const fen = '3k4/8/8/3b4/4N3/8/8/3RK3 w - - 0 1';
  assert.deepEqual(detectDangers(fen, 'w'), []);
});

test('candidates are never padded beyond the 100cp window', () => {
  const candidates = [
    { move: 'e2e4', multipv: 1, score: { type: 'cp', value: 100 }, pv: ['e2e4'] },
    { move: 'd2d4', multipv: 2, score: { type: 'cp', value: -50 }, pv: ['d2d4'] },
    { move: 'g1f3', multipv: 3, score: { type: 'cp', value: 50 }, pv: ['g1f3'] },
  ];
  const picked = selectCandidates(candidates, START, []);
  assert.deepEqual(picked.map((c) => c.square), ['e2', 'g1']);

  const onlyBest = selectCandidates([
    { move: 'e2e4', multipv: 1, score: { type: 'cp', value: 300 }, pv: ['e2e4'] },
    { move: 'd2d4', multipv: 2, score: { type: 'cp', value: 100 }, pv: ['d2d4'] },
  ], START, []);
  assert.equal(onlyBest.length, 1);
  assert.equal(onlyBest[0].square, 'e2');
});

test('candidates dedupe by starting square and cap at three', () => {
  const candidates = [
    { move: 'e2e4', multipv: 1, score: { type: 'cp', value: 50 }, pv: ['e2e4'] },
    { move: 'e2e3', multipv: 2, score: { type: 'cp', value: 45 }, pv: ['e2e3'] },
    { move: 'd2d4', multipv: 3, score: { type: 'cp', value: 40 }, pv: ['d2d4'] },
    { move: 'g1f3', multipv: 4, score: { type: 'cp', value: 35 }, pv: ['g1f3'] },
    { move: 'b1c3', multipv: 5, score: { type: 'cp', value: 30 }, pv: ['b1c3'] },
  ];
  const picked = selectCandidates(candidates, START, []);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map((c) => c.square)).size, 3);
  assert.equal(picked[0].square, 'e2');
});

test('candidate that resolves danger is preferred over positional move', () => {
  // Knight d4 hangs to pawn e5. Candidates: positional a2a3 (best score),
  // Nd4-b3 escaping, positional h2h3. Escape must be circled.
  const fen = '4k3/8/8/4p3/3N4/8/P6P/4K3 w - - 0 1';
  const dangers = detectDangers(fen, 'w');
  assert.equal(dangers[0].square, 'd4');
  const candidates = [
    { move: 'a2a3', multipv: 1, score: { type: 'cp', value: 0 }, pv: ['a2a3'] },
    { move: 'h2h3', multipv: 2, score: { type: 'cp', value: -10 }, pv: ['h2h3'] },
    { move: 'd4b3', multipv: 3, score: { type: 'cp', value: -20 }, pv: ['d4b3'] },
  ];
  const picked = selectCandidates(candidates, fen, dangers);
  assert.ok(picked.some((c) => c.square === 'd4'));
});

test('trial limiter allows 3 distinct destinations, repeats are free', () => {
  const limiter = new TrialLimiter();
  assert.equal(limiter.tryUse('pos1', 'e4').ok, true);
  assert.equal(limiter.tryUse('pos1', 'e4').ok, true);
  assert.equal(limiter.tryUse('pos1', 'd4').ok, true);
  assert.equal(limiter.tryUse('pos1', 'c4').ok, true);
  assert.equal(limiter.tryUse('pos1', 'b4').ok, false);
  assert.equal(limiter.tryUse('pos1', 'e4').ok, true);
  assert.equal(limiter.tryUse('pos2', 'b4').ok, true);
  limiter.clear();
  assert.equal(limiter.tryUse('pos1', 'b4').ok, true);
});

test('trial trigger: trial piece hangs', () => {
  // Ng1-f3 walks into pawn e4, undefended.
  const fen = '4k3/8/8/8/4p3/8/8/4K1N1 w - - 0 1';
  const result = evaluateTrial(fen, 'g1f3');
  assert.ok(result.triggers.some((t) => t.type === 'trial-piece'));
});

test('trial trigger: quiet opening move has no trigger', () => {
  const result = evaluateTrial(START, 'e2e4');
  assert.deepEqual(result.triggers, []);
});

test('trial trigger: allows checkmate', () => {
  // After f3 e5, trial g4 allows Qh4#.
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2';
  const result = evaluateTrial(fen, 'g2g4');
  assert.ok(result.triggers.some((t) => t.type === 'mate'));
});

test('trial trigger: other big piece left hanging', () => {
  // Queen d4 hangs to pawn e5; trial a2a3 ignores it.
  const fen = '4k3/8/8/4p3/3Q4/8/P7/4K3 w - - 0 1';
  const result = evaluateTrial(fen, 'a2a3');
  assert.ok(result.triggers.some((t) => t.type === 'big-piece' && t.square === 'd4'));
});

test('trial trigger: opponent can give check', () => {
  // Trial pawn h2h3; black queen d8 can check along... use rook e8 vs pawn
  // shield: white pawn e2 trial e2e3 still blocks. Instead queen h4 threat:
  // pawn g2 trial g2g3, queen h4xg3+ is check (king e1? no). Use king g1:
  // white Kg1 pawns f2 g2 h2, black Qd4; trial h2h3 allows Qd1+? Rook f1
  // absent, Qd1+ Kh2 forced... queen d4-d1 check along rank.
  const fen = '6k1/8/8/8/3q4/8/5PPP/6K1 w - - 0 1';
  const result = evaluateTrial(fen, 'h2h3');
  assert.ok(result.triggers.some((t) => t.type === 'check' || t.type === 'mate'));
});

test('trial that gives checkmate has no trigger', () => {
  const mate = evaluateTrial(
    'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',
    'd8h4',
  );
  assert.deepEqual(mate.triggers, []);
});

test('teaching state clears fully', () => {
  const state = createTeachingState();
  state.stage = 'trial';
  state.candidates = [{ square: 'e2' }];
  state.trial = { from: 'e2', to: 'e4' };
  state.arrow = { from: 'e2', to: 'e4' };
  state.responseArrow = { from: 'e7', to: 'e5' };
  clearTeachingState(state);
  assert.deepEqual(state, createTeachingState());
});

test('display truncation does not hide big-piece trial trigger (B-02)', () => {
  // Queen d4 (net 800) and rook a1 (net 400) fill the top-2 display slots;
  // knight h4 (net 300) is third. Trial f2f3 ignores all three.
  const fen = '4k3/8/8/4p1p1/3Q3N/8/1p3P2/R3K3 w - - 0 1';
  const shown = detectDangers(fen, 'w');
  assert.equal(shown.length, 2);
  assert.ok(!shown.some((d) => d.square === 'h4'));
  const result = evaluateTrial(fen, 'f2f3');
  assert.ok(result.triggers.some((t) => t.type === 'big-piece' && t.square === 'h4'));
});

test('king is not a lower-value attacker', () => {
  // Queen d4 protected by pawn c3, attacked only by king e5: Kxd4 is illegal
  // (into pawn attack), so no danger and no attacked-by-lower flag.
  const fen = '8/8/8/4k3/3Q4/2P5/8/4K3 w - - 0 1';
  assert.deepEqual(detectDangers(fen, 'w'), []);
});

test('trial pawn double-step can be captured en passant', () => {
  const fen = '4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1';
  const result = evaluateTrial(fen, 'e2e4');
  const trigger = result.triggers.find((t) => t.type === 'trial-piece');
  assert.ok(trigger);
  assert.equal(trigger.enPassant, true);
  assert.equal(trigger.net, 100);
});

test('response arrow is legal and matches the trigger (B-03)', () => {
  // Trial Nf3 hangs to pawn e4. Engine suggesting a positional/illegal move
  // must not become the arrow; the capturing reply must.
  const fen = '4k3/p7/8/8/4p3/8/8/4K1N1 w - - 0 1';
  const evaluation = evaluateTrial(fen, 'g1f3');
  assert.ok(evaluation.triggers.length);
  const positional = chooseResponseArrow(evaluation.fen, evaluation.triggers, 'a7a6');
  assert.equal(positional.uci, 'e4f3');
  const illegal = chooseResponseArrow(evaluation.fen, evaluation.triggers, 'e4e9');
  assert.equal(illegal.uci, 'e4f3');
  const enginePick = chooseResponseArrow(evaluation.fen, evaluation.triggers, 'e4f3');
  assert.equal(enginePick.uci, 'e4f3');
  assert.equal(chooseResponseArrow(evaluation.fen, [], 'e4f3'), null);
});

test('stale trial response for trial A is discarded after switching to B', () => {
  const tokenA = { cancelled: false };
  const tokenB = { cancelled: false };
  const base = {
    stage: 'trial', positionId: '3:fen', atPosition: '3:fen',
  };
  assert.equal(isCurrentTrialResponse({
    ...base, token: tokenA, currentToken: tokenB, trialUci: 'e2e3', responseUci: 'e2e4',
  }), false);
  assert.equal(isCurrentTrialResponse({
    ...base, token: tokenA, currentToken: tokenA, trialUci: 'e7e8q', responseUci: 'e7e8n',
  }), false);
  assert.equal(isCurrentTrialResponse({
    ...base, token: tokenB, currentToken: tokenB, trialUci: 'e2e3', responseUci: 'e2e3',
  }), true);
});

test('trial limiter canUse peeks without consuming; clear resets quota (undo)', () => {
  const limiter = new TrialLimiter();
  limiter.tryUse('pos', 'e4');
  limiter.tryUse('pos', 'd4');
  limiter.tryUse('pos', 'c4');
  assert.equal(limiter.canUse('pos', 'b4'), false);
  assert.equal(limiter.canUse('pos', 'e4'), true);
  assert.equal(limiter.usedCount('pos'), 3);
  limiter.clear();
  assert.equal(limiter.canUse('pos', 'b4'), true);
  assert.equal(limiter.tryUse('pos', 'b4').ok, true);
});

test('trial completing threefold repetition has no response trigger', () => {
  const moves = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1'];
  const fen = 'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 7 4';
  const result = evaluateTrial(fen, 'f6g8', { initialFen: START, moves });
  assert.deepEqual(result.triggers, []);
});

test('trial quota exhaustion survives closing and reopening the hint', () => {
  const limiter = new TrialLimiter();
  const teach = createTeachingState();
  teach.stage = 'candidates';
  for (const dest of ['e4', 'd4', 'c4']) assert.equal(limiter.tryUse('pos', dest).ok, true);
  assert.equal(limiter.exhausted('pos'), true);
  // Closing the hint clears only UI state; exhaustion is limiter-derived.
  clearTeachingState(teach);
  assert.equal(teach.stage, 'idle');
  assert.equal(limiter.exhausted('pos'), true);
  assert.equal(limiter.exhausted('other-pos'), false);
  limiter.clear();
  assert.equal(limiter.exhausted('pos'), false);
});

test('destination after three trials is a normal move, not a refusal', () => {
  const limiter = new TrialLimiter();
  const at = (stage, promotion = false) => destinationAction({
    stage, limiter, positionId: 'pos', promotion,
  });
  // Quota left: hint stages preview, idle moves.
  assert.equal(at('candidates'), 'trial');
  assert.equal(at('arrow'), 'trial');
  assert.equal(at('trial'), 'trial');
  assert.equal(at('idle'), 'move');
  assert.equal(at('candidates', true), 'promotion-trial');
  for (const dest of ['e4', 'd4', 'c4']) limiter.tryUse('pos', dest);
  // Exhausted: a never-tried destination commits normally from every hint
  // stage, and a tried one behaves the same (no backwards refusal).
  assert.equal(at('trial'), 'move');
  assert.equal(at('candidates'), 'move');
  assert.equal(at('arrow'), 'move');
  assert.equal(at('candidates', true), 'promotion-move');
  assert.equal(at('arrow', true), 'promotion-move');
});

test('exhausted quota stays normal-move after closing and reopening hint', () => {
  const limiter = new TrialLimiter();
  for (const dest of ['e4', 'd4', 'c4']) limiter.tryUse('pos', dest);
  const teach = createTeachingState();
  teach.stage = 'trial';
  clearTeachingState(teach); // close hint
  teach.stage = 'candidates'; // reopen hint in the same turn
  assert.equal(destinationAction({
    stage: teach.stage, limiter, positionId: 'pos',
  }), 'move');
  // A new position (next turn) previews again.
  assert.equal(destinationAction({
    stage: teach.stage, limiter, positionId: 'next-pos',
  }), 'trial');
});

test('quota refusal keeps arrow stage, trial falls back to return stage', () => {
  assert.equal(stageAfterTrialQuotaExceeded('arrow', 'candidates'), 'arrow');
  assert.equal(stageAfterTrialQuotaExceeded('candidates', 'arrow'), 'candidates');
  assert.equal(stageAfterTrialQuotaExceeded('trial', 'arrow'), 'arrow');
  assert.equal(stageAfterTrialQuotaExceeded('trial', 'candidates'), 'candidates');
});

test('teaching bar always shows trial quota inside the hint flow', () => {
  assert.match(teachingStageText({ stage: 'candidates', used: 0 }), /試走 0\/3/);
  assert.match(teachingStageText({ stage: 'candidates', used: 0 }), /不會真的走/);
  assert.match(teachingStageText({ stage: 'arrow', used: 1 }), /試走 1\/3/);
  assert.match(
    teachingStageText({ stage: 'trial', used: 2, responseText: '對手可能這樣回' }),
    /對手可能這樣回・試走 2\/3/,
  );
  // No response trigger: neutral wording, never claims the move is safe.
  const quiet = teachingStageText({ stage: 'trial', used: 1 });
  assert.match(quiet, /未發現立即威脅，可就走這步或換一步試・試走 1\/3/);
  assert.doesNotMatch(quiet, /安全/);
});

test('exhausted quota guidance is state-derived and never lingers', () => {
  for (const stage of ['candidates', 'arrow']) {
    assert.equal(
      teachingStageText({ stage, used: 3 }),
      '試走 3/3 已用完，點目的地直接走子',
    );
  }
  assert.match(
    teachingStageText({ stage: 'trial', used: 3 }),
    /試走 3\/3 已用完，點其他目的地直接走子/,
  );
  // Closing the hint, or the next turn starting, clears the guidance
  // because it is recomputed from stage + quota on every refresh.
  assert.equal(teachingStageText({ stage: 'idle', used: 3 }), '');
  assert.match(teachingStageText({ stage: 'candidates', used: 0 }), /試走 0\/3/);
});
