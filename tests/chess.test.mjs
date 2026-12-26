import assert from 'node:assert/strict';
import test from 'node:test';

import { coordsToSquare, orderedSquares, squareToCoords } from '../js/board.js';
import {
  EngineClient,
  LEVELS,
  chooseCandidate,
  classifyCandidate,
  parseCandidates,
} from '../js/engine.js';
import { GameController, pvToSan } from '../js/game.js';
import {
  applyLevelChange,
  applyTeachingChange,
  defaultState,
  loadState,
  sanitizeState,
  saveState,
  teachingDefaultForMode,
  teachingEnabledForGame,
  teachingForNewGame,
  twoPlayerTeachingLocked,
  updateSettings,
} from '../js/storage.js';

function play(game, moves) {
  for (const move of moves) assert.ok(game.move(move), `expected legal move ${move}`);
  return game;
}

test('legal and illegal moves', () => {
  const game = new GameController();
  assert.equal(game.move('e2e5'), null);
  assert.equal(game.moves.length, 0);
  assert.ok(game.move('e2e4'));
  assert.deepEqual(game.historySan(), ['e4']);
});

test('castling', () => {
  const game = play(new GameController(), ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1']);
  assert.equal(game.pieceAt('g1').type, 'k');
  assert.equal(game.pieceAt('f1').type, 'r');
  assert.equal(game.historySan().at(-1), 'O-O');
});

test('en passant', () => {
  const game = play(new GameController(), ['e2e4', 'a7a6', 'e4e5', 'd7d5', 'e5d6']);
  assert.equal(game.pieceAt('d6').type, 'p');
  assert.equal(game.pieceAt('d5'), null);
  assert.equal(game.captured().byWhite.length, 1);
});

test('all promotion choices', () => {
  const fen = '8/P7/8/8/8/8/k6K/8 w - - 0 1';
  for (const promotion of ['q', 'r', 'b', 'n']) {
    const game = new GameController(fen);
    assert.ok(game.move(`a7a8${promotion}`));
    assert.equal(game.pieceAt('a8').type, promotion);
  }
});

test('checkmate and stalemate', () => {
  const mate = play(new GameController(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.equal(mate.status().reason, 'checkmate');
  assert.equal(mate.status().winner, 'b');

  const stalemate = new GameController('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
  assert.equal(stalemate.status().reason, 'stalemate');
});

test('threefold repetition, fifty moves, insufficient material', () => {
  const cycle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  const repeated = play(new GameController(), [...cycle, ...cycle]);
  assert.equal(repeated.status().reason, 'threefold');

  const fifty = new GameController('8/8/8/8/8/8/8/K6k w - - 99 60');
  assert.ok(fifty.move('a1a2'));
  assert.equal(fifty.status().reason, 'fifty');

  const bareKings = new GameController('8/8/8/8/8/8/8/K6k w - - 0 1');
  assert.equal(bareKings.status().reason, 'material');
});

test('save restore and undo preserve history', () => {
  const game = play(new GameController(), ['e2e4', 'e7e5', 'g1f3']);
  const restored = GameController.fromSaved(game.serialize());
  assert.deepEqual(restored.moves, game.moves);
  assert.deepEqual(restored.historySan(), ['e4', 'e5', 'Nf3']);
  assert.equal(restored.undo(2).length, 2);
  assert.deepEqual(restored.historySan(), ['e4']);
});

test('captured pieces and material difference', () => {
  const game = play(new GameController(), ['e2e4', 'd7d5', 'e4d5']);
  const captured = game.captured();
  assert.equal(captured.byWhite[0].type, 'p');
  assert.equal(captured.diff, 1);
});

test('PV converts to SAN', () => {
  assert.equal(pvToSan(undefined, [], ['e2e4', 'e7e5', 'g1f3']), 'e4 e5 Nf3');
});

test('single settings: level remembered across visits, bad storage resets safely', () => {
  const state = defaultState();
  assert.equal(state.settings.level, 1);
  assert.equal('profiles' in state, false);
  assert.equal('activeProfile' in state, false);
  assert.equal('profile' in state.game, false);
  updateSettings(state, { level: 4 });
  assert.equal(state.settings.level, 4);
  // Teaching mode is one global setting.
  assert.equal(state.teaching, true);

  // The chosen level is saved and applied on the next visit.
  const store = new Map();
  const fakeStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  };
  assert.equal(saveState(state, fakeStorage), true);
  assert.equal(loadState(fakeStorage).settings.level, 4);

  const brokenStorage = { getItem: () => '{broken json' };
  assert.equal(loadState(brokenStorage).settings.level, 1);
  assert.equal(sanitizeState({ settings: { level: 99 } }).settings.level, 1);
  assert.equal(sanitizeState(null).settings.level, 1);
});

test('level and teaching changes apply directly to the current AI game', () => {
  // Lv1 AI game in progress, teaching on.
  const state = defaultState();
  state.game.moves = ['e2e4', 'e7e5'];
  state.game.started = true;
  assert.equal(state.game.level, 1);
  assert.equal(state.game.teaching, true);

  // One settings slot: changing the level applies to this game at once
  // and is remembered for next time.
  assert.equal(applyLevelChange(state, 5), 'current');
  assert.equal(state.settings.level, 5);
  assert.equal(state.game.level, 5);
  assert.equal(applyTeachingChange(state, 'ai', false), 'current');
  assert.equal(state.teaching, false);
  assert.equal(state.game.teaching, false);

  // Reload: remembered level and the saved game both keep the new values.
  const reloaded = sanitizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(reloaded.settings.level, 5);
  assert.equal(reloaded.game.level, 5);
  assert.equal(reloaded.game.teaching, false);
  assert.deepEqual(reloaded.game.moves, ['e2e4', 'e7e5']);

  // During a two-player game the level only sets the next AI game.
  state.game.mode = 'two';
  assert.equal(applyLevelChange(state, 2), 'next');
  assert.equal(state.settings.level, 2);
  assert.equal(state.game.level, 5);
});

test('legacy dad/son save migrates to the previously selected settings', () => {
  const legacy = {
    activeProfile: 'son',
    profiles: {
      dad: { level: 4, mode: 'ai', playerColor: 'w', flipped: false },
      son: { level: 2, mode: 'two', playerColor: 'b', flipped: true },
    },
    game: {
      mode: 'ai', profile: 'dad', level: 4, teaching: true,
      moves: ['e2e4', 'e7e5'], started: true,
    },
  };
  const migrated = sanitizeState(legacy);
  // The selected slot (son) becomes the single settings, level included.
  assert.deepEqual(migrated.settings, { level: 2, mode: 'two', playerColor: 'b', flipped: true });
  assert.equal('profiles' in migrated, false);
  assert.equal('activeProfile' in migrated, false);
  // The in-progress game survives; its legacy profile field is dropped.
  assert.equal('profile' in migrated.game, false);
  assert.equal(migrated.game.level, 4);
  assert.deepEqual(migrated.game.moves, ['e2e4', 'e7e5']);
  const restored = GameController.fromSaved(migrated.game);
  assert.deepEqual(restored.historySan(), ['e4', 'e5']);

  // Selected the other way: dad's level wins instead.
  const dadSelected = sanitizeState({ ...legacy, activeProfile: 'dad' });
  assert.equal(dadSelected.settings.level, 4);

  // Missing/invalid selection falls back to the old default slot.
  assert.equal(sanitizeState({ profiles: legacy.profiles }).settings.level, 4);

  // No legacy data at all: current defaults.
  assert.equal(sanitizeState({}).settings.level, 1);
});

test('two-player teaching locks after game starts', () => {
  const game = { mode: 'two', started: false, teaching: false };
  assert.equal(teachingEnabledForGame(game), false);
  assert.equal(twoPlayerTeachingLocked(game), false);
  game.started = true;
  assert.equal(twoPlayerTeachingLocked(game), true);
  assert.equal(teachingEnabledForGame({ ...game, teaching: true }), true);
  assert.equal(teachingEnabledForGame({ mode: 'ai', teaching: false }), false);
});

test('teaching defaults follow mode; switch resets, same-mode new game keeps manual choice', () => {
  assert.equal(teachingDefaultForMode('ai'), true);
  assert.equal(teachingDefaultForMode('two'), false);

  // AI game with teaching manually turned off: switching to two-player
  // resets to the two-player default (off), switching back to AI resets
  // to on, overriding the manual off.
  const ai = defaultState();
  applyTeachingChange(ai, 'ai', false);
  assert.equal(teachingForNewGame(ai, 'two', { modeSwitch: true }), false);
  const two = defaultState();
  two.game.mode = 'two';
  two.game.teaching = true; // manual on for a teaching game
  two.twoTeaching = true;
  assert.equal(teachingForNewGame(two, 'ai', { modeSwitch: true }), true);
  // Even a remembered AI-off preference is overridden by the switch.
  two.teaching = false;
  assert.equal(teachingForNewGame(two, 'ai', { modeSwitch: true }), true);
  // And a remembered two-player-on preference is overridden switching in.
  ai.twoTeaching = true;
  assert.equal(teachingForNewGame(ai, 'two', { modeSwitch: true }), false);

  // Same mode, next game: manual choice is kept both ways.
  assert.equal(teachingForNewGame(ai, 'ai'), false);
  assert.equal(teachingForNewGame(two, 'two'), true);
  // Finished locked two-player game: next game uses the preference set
  // after the game ended.
  two.game.started = true;
  assert.equal(teachingForNewGame(two, 'two', { over: true, pendingTeaching: false }), false);
  assert.equal(teachingForNewGame(two, 'two', { over: true }), true);

  // Restoring a saved in-progress game keeps its teaching value; the
  // mode default never overwrites it.
  const savedTwo = sanitizeState({
    teaching: false,
    twoTeaching: true,
    game: { mode: 'two', teaching: true, started: true, moves: ['e2e4'] },
  });
  assert.equal(savedTwo.game.teaching, true);
  const savedAi = sanitizeState({
    teaching: false,
    game: { mode: 'ai', teaching: false, started: true, moves: ['e2e4', 'e7e5'] },
  });
  assert.equal(savedAi.game.teaching, false);
  // No save at all: fresh start follows the AI default.
  assert.equal(defaultState().game.teaching, teachingDefaultForMode('ai'));
});

test('legacy hint settings migrate to teaching mode', () => {
  const aiSave = sanitizeState({
    profiles: { dad: { level: 1, hintEnabled: false } },
    game: { mode: 'ai', hintEnabled: false, moves: [] },
  });
  assert.equal(aiSave.teaching, false);
  assert.equal(aiSave.game.teaching, false);

  const twoSave = sanitizeState({
    game: { mode: 'two', twoPlayerHintAllowed: true, started: true, moves: ['e2e4'] },
  });
  assert.equal(twoSave.game.teaching, true);
  assert.equal(twoPlayerTeachingLocked(twoSave.game), true);

  const fresh = sanitizeState(null);
  assert.equal(fresh.teaching, true);
  assert.equal(fresh.game.teaching, true);
});

test('board coordinates flip correctly', () => {
  assert.deepEqual(squareToCoords('a8', false), { file: 0, rank: 8, row: 0, col: 0 });
  assert.deepEqual(squareToCoords('a8', true), { file: 0, rank: 8, row: 7, col: 7 });
  assert.equal(coordsToSquare(0, 0, false), 'a8');
  assert.equal(coordsToSquare(0, 0, true), 'h1');
  assert.equal(orderedSquares(true)[0], 'h1');
  assert.equal(orderedSquares(true).at(-1), 'a8');
});

test('difficulty classification boundaries and mate handling', () => {
  const cfg = LEVELS[1];
  const best = { move: 'e2e4', score: { type: 'cp', value: 100 } };
  assert.equal(classifyCandidate({ move: 'd2d4', score: { type: 'cp', value: -20 } }, best, cfg).category, 'general');
  assert.equal(classifyCandidate({ move: 'd2d4', score: { type: 'cp', value: -300 } }, best, cfg).category, 'major');
  assert.equal(classifyCandidate({ move: 'd2d4', score: { type: 'cp', value: -651 } }, best, cfg).category, 'catastrophic');

  const mateBest = { move: 'a1a8', score: { type: 'mate', value: 1 } };
  assert.equal(
    classifyCandidate({ move: 'a1a7', score: { type: 'cp', value: 900 } }, mateBest, cfg).category,
    'major',
  );
  assert.equal(
    classifyCandidate({ move: 'a1a7', score: { type: 'mate', value: -2 } }, best, cfg).category,
    'major',
  );
});

test('difficulty choice respects cooldown and falls back to better pool', () => {
  const cfg = LEVELS[1];
  const candidates = [
    { move: 'e2e4', multipv: 1, score: { type: 'cp', value: 100 }, pv: ['e2e4'] },
    { move: 'd2d4', multipv: 2, score: { type: 'cp', value: -300 }, pv: ['d2d4'] },
    { move: 'a2a3', multipv: 3, score: { type: 'cp', value: -900 }, pv: ['a2a3'] },
  ];
  const rolls = [0.99, 0];
  const chosen = chooseCandidate(candidates, cfg, () => rolls.shift() ?? 0, 2);
  assert.equal(chosen.move, 'e2e4');
  assert.equal(chosen.cooldownAfter, 1);

  const majorRolls = [0.99, 0];
  const major = chooseCandidate(candidates, cfg, () => majorRolls.shift() ?? 0, 0);
  assert.equal(major.move, 'd2d4');
  assert.equal(major.cooldownAfter, 1);
});

test('Lv1 is weaker than Lv2 and Lv3 is unchanged', () => {
  assert.ok(LEVELS[1].weights.best < LEVELS[2].weights.best);
  assert.ok(LEVELS[1].weights.major > LEVELS[2].weights.major);
  assert.ok(LEVELS[1].general[1] > LEVELS[2].general[1]);
  assert.ok(LEVELS[1].major[1] > LEVELS[2].major[1]);
  assert.ok(LEVELS[1].cooldown < LEVELS[2].cooldown);
  assert.equal(LEVELS[3].skill, 5);
});

test('candidate parser uses one depth only', () => {
  const candidates = parseCandidates([
    'info depth 1 multipv 1 score cp 10 pv e2e4 e7e5',
    'info depth 2 multipv 2 score cp 5 pv d2d4 d7d5',
    'info depth 2 multipv 1 score cp 20 pv e2e4 e7e5',
  ]);
  assert.deepEqual(candidates.map((c) => c.move), ['e2e4', 'd2d4']);
  assert.ok(candidates.every((c) => c.depth === 2));
});

class FakeWorker {
  constructor({ hangOnStop = false, hangUci = false, hangReady = false } = {}) {
    this.listeners = new Map();
    this.commands = [];
    this.terminated = false;
    this.hangOnStop = hangOnStop;
    this.hangUci = hangUci;
    this.hangReady = hangReady;
    this.searching = false;
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  emit(data) {
    for (const listener of this.listeners.get('message') || []) listener({ data });
  }

  postMessage(command) {
    this.commands.push(command);
    queueMicrotask(() => {
      if (command === 'uci') { if (!this.hangUci) this.emit('uciok'); }
      else if (command === 'isready') { if (!this.hangReady) this.emit('readyok'); }
      else if (command.startsWith('go ')) {
        this.searching = true;
        if (command.includes('movetime 1800')) return;
        this.emit('info depth 2 multipv 1 score cp 30 pv e2e4 e7e5');
        this.emit('info depth 2 multipv 2 score cp -100 pv d2d4 d7d5');
        this.searching = false;
        this.emit('bestmove e2e4');
      } else if (command === 'stop' && this.searching && !this.hangOnStop) {
        this.searching = false;
        this.emit('bestmove e2e4');
      }
    });
  }

  terminate() {
    this.terminated = true;
  }
}

test('engine client searches and chooses a legal candidate', async () => {
  const worker = new FakeWorker();
  const engine = new EngineClient({ workerFactory: () => worker });
  const result = await engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 1,
    cooldown: 0,
    rng: () => 0,
  });
  assert.equal(result.move, 'e2e4');
  assert.ok(worker.commands.some((c) => c.startsWith('position fen ')));
  assert.ok(worker.commands.includes('setoption name UCI_LimitStrength value false'));
});

test('engine cancellation waits for bestmove before next search', async () => {
  const worker = new FakeWorker();
  const engine = new EngineClient({ workerFactory: () => worker, cancelTimeoutMs: 100 });
  const token = { cancelled: false };
  const first = engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 5,
    searchTimeoutMs: 1000,
    token,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // No token must never force-cancel someone else's search.
  assert.equal(engine.cancelCurrent(), false);
  assert.equal(engine.cancelCurrent(null), false);
  assert.equal(worker.commands.includes('stop'), false);
  token.cancelled = true;
  assert.equal(engine.cancelCurrent(token), true);
  const cancelled = await first;
  assert.equal(cancelled.cancelled, true);

  const second = await engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 1,
    rng: () => 0,
  });
  assert.equal(second.move, 'e2e4');
});

test('engine cancellation timeout terminates and rebuilds worker', async () => {
  const workers = [];
  const engine = new EngineClient({
    workerFactory: () => {
      const worker = new FakeWorker({ hangOnStop: workers.length === 0 });
      workers.push(worker);
      return worker;
    },
    cancelTimeoutMs: 20,
  });
  const token = { cancelled: false };
  const pending = engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 5,
    searchTimeoutMs: 1000,
    token,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  token.cancelled = true;
  engine.cancelCurrent(token);
  const cancelled = await pending;
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.timedOut, true);
  assert.equal(workers[0].terminated, true);

  const next = await engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 1,
    rng: () => 0,
  });
  assert.equal(next.move, 'e2e4');
  assert.equal(workers.length, 2);
});

test('candidate parser falls back to last complete depth', () => {
  const candidates = parseCandidates([
    'info depth 2 multipv 1 score cp 20 pv e2e4 e7e5',
    'info depth 2 multipv 2 score cp 5 pv d2d4 d7d5',
    'info depth 3 multipv 1 score cp 25 pv e2e4 e7e5',
  ]);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((c) => c.depth === 2));

  // Single legal move: width 1 at every depth is complete, keep deepest.
  const single = parseCandidates([
    'info depth 2 multipv 1 score cp 20 pv e2e4',
    'info depth 3 multipv 1 score cp 25 pv e2e4',
  ]);
  assert.equal(single[0].depth, 3);
});

test('cancelCurrent only stops the matching request token', async () => {
  const worker = new FakeWorker();
  const engine = new EngineClient({ workerFactory: () => worker, cancelTimeoutMs: 100 });
  const token = { cancelled: false };
  const pending = engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 5,
    searchTimeoutMs: 1000,
    token,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(engine.cancelCurrent({ cancelled: false }), false);
  assert.equal(worker.commands.includes('stop'), false);
  token.cancelled = true;
  assert.equal(engine.cancelCurrent(token), true);
  assert.equal((await pending).cancelled, true);
});

test('engine retry immediately finishes the active search', async () => {
  const workers = [];
  const engine = new EngineClient({
    workerFactory: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    cancelTimeoutMs: 5000,
  });
  const pending = engine.search({
    initialFen: defaultState().game.initialFen,
    moves: [],
    level: 5,
    searchTimeoutMs: 10000,
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await engine.retry();
  const result = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 200)),
  ]);
  assert.equal(result.cancelled, true);
  assert.equal(workers.length, 2);
});

test('legacy migration prefers current user; two-player choice remembered', () => {
  const migrated = sanitizeState({
    activeProfile: 'son',
    profiles: {
      dad: { level: 1, hintEnabled: true },
      son: { level: 2, hintEnabled: false },
    },
    game: { mode: 'ai', moves: [] },
  });
  assert.equal(migrated.teaching, false);
  assert.equal(migrated.twoTeaching, null);

  const remembered = sanitizeState({ teaching: true, twoTeaching: true, game: { moves: [] } });
  assert.equal(remembered.teaching, true);
  assert.equal(remembered.twoTeaching, true);
});

test('retry during init (uciok/readyok wait) isolates worker generations', async () => {
  for (const hang of [{ hangUci: true }, { hangReady: true }]) {
    const workers = [];
    const engine = new EngineClient({
      workerFactory: () => {
        const worker = new FakeWorker(workers.length === 0 ? hang : {});
        workers.push(worker);
        return worker;
      },
      initTimeoutMs: 60,
    });
    const pending = engine.search({
      initialFen: defaultState().game.initialFen,
      moves: [],
      level: 1,
      rng: () => 0,
    });
    const rejection = assert.rejects(pending, /restarted/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await engine.retry();
    await rejection;
    assert.equal(workers.length, 2);
    assert.equal(workers[0].terminated, true);
    assert.equal(workers[1].terminated, false);
    // Old worker's init timeout must not terminate the replacement.
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(workers[1].terminated, false);
    const next = await engine.search({
      initialFen: defaultState().game.initialFen,
      moves: [],
      level: 1,
      rng: () => 0,
    });
    assert.equal(next.move, 'e2e4');
    assert.equal(workers.length, 2);
  }
});

test('migration source follows saved game mode', () => {
  // Two-player legacy game: its teaching value feeds twoTeaching, and the
  // AI preference comes from the previously selected legacy slot, not the game.
  const two = sanitizeState({
    activeProfile: 'son',
    profiles: { dad: { hintEnabled: true }, son: { hintEnabled: false } },
    game: { mode: 'two', teaching: true, hintEnabled: true, moves: ['e2e4'], started: true },
  });
  assert.equal(two.twoTeaching, true);
  assert.equal(two.teaching, false);
  assert.equal(two.game.teaching, true);

  const ai = sanitizeState({
    activeProfile: 'son',
    profiles: { son: { hintEnabled: true } },
    game: { mode: 'ai', hintEnabled: false, twoPlayerHintAllowed: true, moves: [] },
  });
  assert.equal(ai.teaching, false);
  assert.equal(ai.twoTeaching, true);
});
