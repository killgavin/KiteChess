export const STORAGE_KEY = 'kite-chess:v1';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Legacy saves kept one settings slot per person (dad/son) plus the
// currently selected one. They are only read during migration below;
// new saves carry a single `settings` object.
const LEGACY_PROFILE_IDS = ['dad', 'son'];

function settingsDefaults() {
  return {
    level: 1,
    mode: 'ai',
    playerColor: 'w',
    flipped: false,
  };
}

export function defaultState() {
  return {
    version: 1,
    // Teaching defaults follow the mode (AI on, two-player off; see
    // teachingDefaultForMode). These slots remember a manual override
    // within the same mode only: switching mode resets to the default.
    teaching: true,
    // Last two-player teaching choice; null = never chosen, defaults off.
    // Kept apart from `teaching` so a two-player game does not overwrite
    // the human-vs-AI preference (and vice versa).
    twoTeaching: null,
    // Single settings slot: the level (and mode/color/flip) last used is
    // remembered and applied on the next visit, like a typical chess app.
    settings: settingsDefaults(),
    game: {
      initialFen: START_FEN,
      moves: [],
      mode: 'ai',
      playerColor: 'w',
      level: 1,
      teaching: true,
      flipped: false,
      resigned: null,
      cooldown: 0,
      started: false,
    },
  };
}

function clampLevel(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : fallback;
}

function sanitizeSettings(raw, fallback) {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  return {
    level: clampLevel(raw.level, fallback.level),
    mode: raw.mode === 'two' ? 'two' : 'ai',
    playerColor: raw.playerColor === 'b' ? 'b' : 'w',
    flipped: raw.flipped === true,
  };
}

function sanitizeGame(raw, fallback) {
  if (!raw || typeof raw !== 'object') return { ...fallback, moves: [] };
  const moves = Array.isArray(raw.moves)
    ? raw.moves.filter((m) => typeof m === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))
    : [];
  return {
    initialFen: typeof raw.initialFen === 'string' && raw.initialFen.trim() ? raw.initialFen : START_FEN,
    moves,
    mode: raw.mode === 'two' ? 'two' : 'ai',
    playerColor: raw.playerColor === 'b' ? 'b' : 'w',
    level: clampLevel(raw.level, fallback.level),
    // A legacy `profile` field on the saved game is ignored (dropped):
    // the in-progress game itself carries over unchanged.
    // Migrate the pre-teaching-mode hint settings: AI games used
    // hintEnabled, two-player games used twoPlayerHintAllowed (locked).
    teaching: typeof raw.teaching === 'boolean'
      ? raw.teaching
      : raw.mode === 'two'
        ? raw.twoPlayerHintAllowed === true
        : raw.hintEnabled !== false,
    flipped: raw.flipped === true,
    resigned: raw.resigned === 'w' || raw.resigned === 'b' ? raw.resigned : null,
    cooldown: Number.isInteger(raw.cooldown) && raw.cooldown >= 0 && raw.cooldown <= 10 ? raw.cooldown : 0,
    started: raw.started === true || moves.length > 0,
  };
}

export function sanitizeState(raw) {
  const fallback = defaultState();
  if (!raw || typeof raw !== 'object') return fallback;
  const game = sanitizeGame(raw.game, fallback.game);
  // Which legacy slot was selected last; only used to migrate old saves.
  const legacyActive = LEGACY_PROFILE_IDS.includes(raw.activeProfile) ? raw.activeProfile : 'dad';
  return {
    version: 1,
    // Migration source depends on the saved game's mode: an AI game's
    // hintEnabled is the AI preference; a two-player game's legacy fields
    // belong to twoTeaching, so fall back to the previously selected
    // legacy slot's hintEnabled.
    teaching: typeof raw.teaching === 'boolean'
      ? raw.teaching
      : game.mode === 'ai' && typeof raw.game?.hintEnabled === 'boolean'
        ? raw.game.hintEnabled
        : typeof raw.profiles?.[legacyActive]?.hintEnabled === 'boolean'
          ? raw.profiles[legacyActive].hintEnabled
          : raw.profiles?.dad?.hintEnabled !== false,
    twoTeaching: typeof raw.twoTeaching === 'boolean'
      ? raw.twoTeaching
      : typeof raw.game?.twoPlayerHintAllowed === 'boolean'
        ? raw.game.twoPlayerHintAllowed
        : game.mode === 'two' && typeof raw.game?.teaching === 'boolean'
          ? raw.game.teaching
          : null,
    // Single settings: prefer the new shape; otherwise migrate the
    // previously selected legacy slot (its level becomes the one level).
    settings: raw.settings && typeof raw.settings === 'object'
      ? sanitizeSettings(raw.settings, fallback.settings)
      : sanitizeSettings(raw.profiles?.[legacyActive], fallback.settings),
    game,
  };
}

export function loadState(storage = globalThis.localStorage) {
  try {
    const text = storage?.getItem(STORAGE_KEY);
    if (!text) return defaultState();
    return sanitizeState(JSON.parse(text));
  } catch {
    return defaultState();
  }
}

export function saveState(state, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(sanitizeState(state)));
    return true;
  } catch {
    return false;
  }
}

export function updateSettings(state, patch) {
  state.settings = sanitizeSettings(
    { ...state.settings, ...patch },
    settingsDefaults(),
  );
  return state.settings;
}

// Changing the level saves it as the remembered level and, when the
// current game is human-vs-AI, applies to that game immediately. During
// a two-player game it only sets the level for the next AI game.
export function applyLevelChange(state, level) {
  updateSettings(state, { level });
  if (state.game.mode === 'ai') {
    state.game.level = state.settings.level;
    return 'current';
  }
  return 'next';
}

// Apply a teaching checkbox change. Returns where the choice landed:
// 'current' (this game), 'next' (preference for the next game only), or
// 'ignored' (locked two-player game still in progress).
export function applyTeachingChange(state, pendingMode, value, { over = false } = {}) {
  if (pendingMode !== state.game.mode) {
    if (pendingMode === 'two') state.twoTeaching = value;
    else state.teaching = value;
    return 'next';
  }
  if (twoPlayerTeachingLocked(state.game)) {
    if (!over) return 'ignored';
    state.twoTeaching = value;
    return 'next';
  }
  state.game.teaching = value;
  if (pendingMode === 'two') state.twoTeaching = value;
  else state.teaching = value;
  return 'current';
}

export function teachingEnabledForGame(game) {
  return game?.teaching === true;
}

// Teaching follows the mode by default: human-vs-AI on, two-player off.
// The checkbox can still override it (AI any time; two-player before the
// game starts or after it ends). Switching mode resets to the new mode's
// default, while starting another game in the same mode keeps the manual
// choice, so a run of same-mode games does not need re-toggling.
export function teachingDefaultForMode(mode) {
  return mode !== 'two';
}

// Teaching value for a game about to start in `pendingMode`.
// - Mode switch (pendingMode differs from the current game): the new
//   mode's default, overriding any earlier manual choice.
// - Same mode: the current game's value, except a finished locked
//   two-player game, where the checkbox already set the next game's
//   preference (pendingTeaching / twoTeaching).
export function teachingForNewGame(state, pendingMode, {
  modeSwitch = false,
  over = false,
  pendingTeaching = null,
} = {}) {
  if (modeSwitch && pendingMode !== state.game.mode) {
    return teachingDefaultForMode(pendingMode);
  }
  if (pendingMode === state.game.mode) {
    if (pendingMode === 'two' && twoPlayerTeachingLocked(state.game) && over) {
      return pendingTeaching ?? state.twoTeaching ?? state.game.teaching;
    }
    return state.game.teaching;
  }
  if (pendingTeaching !== null) return pendingTeaching;
  return pendingMode === 'two' ? (state.twoTeaching ?? false) : state.teaching;
}

export function twoPlayerTeachingLocked(game) {
  return game?.mode === 'two' && game.started === true;
}
