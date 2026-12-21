export const STORAGE_KEY = 'kite-chess:v1';
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const PROFILE_IDS = ['dad', 'son'];

function profileDefaults(level) {
  return {
    level,
    mode: 'ai',
    playerColor: 'w',
    flipped: false,
  };
}

export function defaultState() {
  return {
    version: 1,
    activeProfile: 'dad',
    // Teaching mode is one global setting (not per profile): remember the
    // last choice. Human-vs-AI defaults on; two-player defaults off and is
    // locked per game (see game.teaching).
    teaching: true,
    // Last two-player teaching choice; null = never chosen, defaults off.
    // Kept apart from `teaching` so a two-player game does not overwrite the
    // human-vs-AI preference (and vice versa).
    twoTeaching: null,
    profiles: {
      dad: profileDefaults(1),
      son: profileDefaults(2),
    },
    game: {
      initialFen: START_FEN,
      moves: [],
      mode: 'ai',
      playerColor: 'w',
      level: 1,
      profile: 'dad',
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

function sanitizeProfile(raw, fallback) {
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
    profile: PROFILE_IDS.includes(raw.profile) ? raw.profile : 'dad',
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
  const activeProfile = PROFILE_IDS.includes(raw.activeProfile) ? raw.activeProfile : 'dad';
  return {
    version: 1,
    activeProfile,
    // Migration source depends on the saved game's mode: an AI game's
    // hintEnabled is the AI preference; a two-player game's legacy fields
    // belong to twoTeaching, so fall back to the current user's profile.
    teaching: typeof raw.teaching === 'boolean'
      ? raw.teaching
      : game.mode === 'ai' && typeof raw.game?.hintEnabled === 'boolean'
        ? raw.game.hintEnabled
        : typeof raw.profiles?.[activeProfile]?.hintEnabled === 'boolean'
          ? raw.profiles[activeProfile].hintEnabled
          : raw.profiles?.dad?.hintEnabled !== false,
    twoTeaching: typeof raw.twoTeaching === 'boolean'
      ? raw.twoTeaching
      : typeof raw.game?.twoPlayerHintAllowed === 'boolean'
        ? raw.game.twoPlayerHintAllowed
        : game.mode === 'two' && typeof raw.game?.teaching === 'boolean'
          ? raw.game.teaching
          : null,
    profiles: {
      dad: sanitizeProfile(raw.profiles?.dad, fallback.profiles.dad),
      son: sanitizeProfile(raw.profiles?.son, fallback.profiles.son),
    },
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

export function updateProfile(state, profileId, patch) {
  if (!PROFILE_IDS.includes(profileId)) throw new Error(`unknown profile: ${profileId}`);
  state.profiles[profileId] = sanitizeProfile(
    { ...state.profiles[profileId], ...patch },
    defaultState().profiles[profileId],
  );
  return state.profiles[profileId];
}

// Changing the active profile's level only touches the saved game when the
// game belongs to that profile; adjusting the other person's level saves
// their preference for their next game and leaves the current game alone.
export function applyLevelChange(state, level) {
  updateProfile(state, state.activeProfile, { level });
  if (state.game.mode === 'ai' && state.game.profile === state.activeProfile) {
    state.game.level = state.profiles[state.activeProfile].level;
    return 'current';
  }
  return 'next';
}

// Apply a teaching checkbox change. Returns where the choice landed:
// 'current' (this game), 'next' (preference for the next game only), or
// 'ignored' (locked two-player game still in progress). Adjusting settings
// while the other profile is active never changes the current AI game.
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
  if (state.game.mode === 'ai' && state.activeProfile !== state.game.profile) {
    state.teaching = value;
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

export function twoPlayerTeachingLocked(game) {
  return game?.mode === 'two' && game.started === true;
}
