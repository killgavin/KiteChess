export const LEVELS = {
  1: {
    label: 'Lv1 入門',
    depth: 2,
    multipv: 16,
    skill: 20,
    weights: { best: 0.25, general: 0.60, major: 0.15 },
    general: [100, 350],
    major: [350, 700],
    cooldown: 2,
  },
  2: {
    label: 'Lv2 初級',
    depth: 4,
    multipv: 12,
    skill: 20,
    weights: { best: 0.50, general: 0.45, major: 0.05 },
    general: [50, 180],
    major: [180, 400],
    cooldown: 3,
  },
  3: { label: 'Lv3 中級', movetime: 500, multipv: 1, skill: 5 },
  4: { label: 'Lv4 進階', movetime: 1000, multipv: 1, skill: 12 },
  5: { label: 'Lv5 挑戰', movetime: 1800, multipv: 1, skill: 20 },
};

export function classifyCandidate(candidate, best, cfg) {
  const b = best.score;
  const c = candidate.score;
  if (candidate.move === best.move) return { category: 'best', deltaCp: 0 };
  if (b.type === 'mate' && b.value > 0) {
    if (c.type === 'mate' && c.value > 0) {
      return { category: c.value <= b.value + 1 ? 'best' : 'general', deltaCp: null, note: 'slower mate' };
    }
    return { category: 'major', deltaCp: null, note: 'missed forced mate' };
  }
  if (b.type === 'cp' && c.type === 'mate' && c.value < 0) {
    return { category: 'major', deltaCp: null, note: 'allows forced mate' };
  }
  if (b.type === 'mate' && b.value < 0) {
    if (c.type === 'mate' && c.value < 0) return { category: 'general', deltaCp: null, note: 'mated anyway' };
    return { category: 'best', deltaCp: null, note: 'avoids mate' };
  }
  if (b.type === 'cp' && c.type === 'cp') {
    const delta = b.value - c.value;
    if (delta < cfg.general[0]) return { category: 'best', deltaCp: delta, note: 'near-best' };
    if (delta < cfg.general[1]) return { category: 'general', deltaCp: delta };
    if (delta <= cfg.major[1]) return { category: 'major', deltaCp: delta };
    return { category: 'catastrophic', deltaCp: delta, note: 'beyond major cap' };
  }
  return { category: 'general', deltaCp: null, note: 'mixed score types' };
}

export function chooseCandidate(candidates, cfg, rng = Math.random, cooldown = 0) {
  if (!candidates?.length) throw new Error('no engine candidates');
  const sorted = [...candidates].sort((a, b) => a.multipv - b.multipv);
  const best = sorted[0];
  const pools = { best: [], general: [], major: [], catastrophic: [] };
  for (const candidate of sorted) {
    const classified = classifyCandidate(candidate, best, cfg);
    pools[classified.category].push({ ...candidate, ...classified });
  }
  const weights = { ...cfg.weights };
  if (cooldown > 0) weights.major = 0;
  const total = weights.best + weights.general + weights.major;
  let roll = rng() * total;
  let wanted = 'best';
  if ((roll -= weights.best) >= 0) wanted = roll < weights.general ? 'general' : 'major';
  const order = {
    major: ['major', 'general', 'best'],
    general: ['general', 'best'],
    best: ['best'],
  }[wanted];
  for (const category of order) {
    if (!pools[category].length) continue;
    const chosen = pools[category][Math.floor(rng() * pools[category].length)];
    return {
      ...chosen,
      wantedCategory: wanted,
      category,
      cooldownAfter: category === 'major' ? cfg.cooldown : Math.max(0, cooldown - 1),
      poolSizes: Object.fromEntries(Object.entries(pools).map(([k, v]) => [k, v.length])),
    };
  }
  throw new Error('no selectable engine candidate');
}

export function parseCandidates(lines) {
  const byKey = new Map();
  let maxDepth = 0;
  for (const line of lines) {
    if (!line.startsWith('info ') || !line.includes(' pv ')) continue;
    const depth = Number(line.match(/\bdepth (\d+)/)?.[1] || 0);
    const multipv = Number(line.match(/\bmultipv (\d+)/)?.[1] || 1);
    const cp = line.match(/\bscore cp (-?\d+)/);
    const mate = line.match(/\bscore mate (-?\d+)/);
    const pv = line.split(' pv ')[1]?.trim().split(/\s+/).filter(Boolean) || [];
    if (!pv.length || (!cp && !mate)) continue;
    maxDepth = Math.max(maxDepth, depth);
    byKey.set(`${depth}:${multipv}`, {
      depth,
      multipv,
      score: cp ? { type: 'cp', value: Number(cp[1]) } : { type: 'mate', value: Number(mate[1]) },
      pv,
      move: pv[0],
    });
  }
  // A search stopped mid-depth leaves the highest depth incomplete (fewer
  // MultiPV lines than earlier depths). Use the highest *complete* depth:
  // the expected width is the widest any depth reached. A single legal move
  // is complete at width 1 at every depth, so it is kept.
  const byDepth = new Map();
  for (const candidate of byKey.values()) {
    if (!byDepth.has(candidate.depth)) byDepth.set(candidate.depth, []);
    byDepth.get(candidate.depth).push(candidate);
  }
  const expectedWidth = Math.max(0, ...[...byDepth.values()].map((list) => list.length));
  let depth = maxDepth;
  while (depth > 0 && (byDepth.get(depth)?.length || 0) < expectedWidth) depth -= 1;
  const candidates = byDepth.get(depth) || byDepth.get(maxDepth) || [];
  return candidates.sort((a, b) => a.multipv - b.multipv);
}

export function buildPositionCommand(initialFen, moves = []) {
  const suffix = moves.length ? ` moves ${moves.join(' ')}` : '';
  return `position fen ${initialFen}${suffix}`;
}

export function buildGoCommand(cfg) {
  if (cfg.depth) return `go depth ${cfg.depth}`;
  return `go movetime ${cfg.movetime}`;
}

function defaultWorkerFactory() {
  return new Worker(new URL('../vendor/stockfish-19-lite-single.js', import.meta.url));
}

export class EngineClient {
  constructor({ workerFactory = defaultWorkerFactory, cancelTimeoutMs = 2000, initTimeoutMs = 15000 } = {}) {
    this.workerFactory = workerFactory;
    this.cancelTimeoutMs = cancelTimeoutMs;
    this.initTimeoutMs = initTimeoutMs;
    this.worker = null;
    this.readyPromise = null;
    this.lineWaiters = new Set();
    this.active = null;
    this.tail = Promise.resolve();
    this.nextId = 1;
    this.failed = null;
    this.generation = 0;
  }

  async ensureReady() {
    if (this.readyPromise) return this.readyPromise;
    this.failed = null;
    const generation = ++this.generation;
    let worker = null;
    this.readyPromise = (async () => {
      worker = this.workerFactory();
      this.worker = worker;
      // Generation guard: lines/errors from a terminated previous worker
      // must not resolve waiters or finish a search of the new worker.
      worker.addEventListener('message', (event) => {
        if (this.generation === generation && this.worker === worker) {
          this.handleLine(String(event.data));
        }
      });
      worker.addEventListener?.('error', (event) => {
        if (this.generation !== generation || this.worker !== worker) return;
        const error = new Error(event?.message || 'engine worker error');
        this.failed = error;
        this.rejectWaiters(error, generation);
        if (this.active) this.finishActive({ error });
      });
      const stale = () => this.generation !== generation || this.worker !== worker;
      const uciok = this.waitForLine((line) => line === 'uciok', this.initTimeoutMs, generation);
      this.send('uci');
      await uciok;
      // A retry during init replaces the worker; this stale init must not
      // send commands to (or later terminate) the new worker.
      if (stale()) throw new Error('engine worker restarted during init');
      const readyok = this.waitForLine((line) => line === 'readyok', this.initTimeoutMs, generation);
      this.send('isready');
      await readyok;
      if (stale()) throw new Error('engine worker restarted during init');
      return true;
    })().catch((error) => {
      // Only the current generation may record failure / terminate; a stale
      // init failing late must not kill the replacement worker.
      if (this.generation === generation && this.worker === worker) {
        this.failed = error;
        this.readyPromise = null;
        this.terminateWorker();
      }
      throw error;
    });
    return this.readyPromise;
  }

  send(command) {
    if (!this.worker) throw new Error('engine worker is not running');
    this.worker.postMessage(command);
  }

  handleLine(line) {
    for (const waiter of [...this.lineWaiters]) {
      if (waiter.predicate(line)) {
        this.lineWaiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      }
    }
    if (this.active) {
      this.active.lines.push(line);
      if (line.startsWith('bestmove ')) {
        const bestmove = line.split(/\s+/)[1];
        this.finishActive({ bestmove, lines: [...this.active.lines], cancelled: this.active.cancelled });
      }
    }
  }

  waitForLine(predicate, timeoutMs, generation = this.generation) {
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null, generation };
      waiter.timer = setTimeout(() => {
        this.lineWaiters.delete(waiter);
        reject(new Error('engine response timeout'));
      }, timeoutMs);
      this.lineWaiters.add(waiter);
    });
  }

  rejectWaiters(error, generation = null) {
    for (const waiter of [...this.lineWaiters]) {
      if (generation !== null && waiter.generation !== generation) continue;
      this.lineWaiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  finishActive(result) {
    const active = this.active;
    if (!active) return;
    this.active = null;
    if (active.cancelTimer) clearTimeout(active.cancelTimer);
    if (active.searchTimer) clearTimeout(active.searchTimer);
    active.resolve(result);
  }

  terminateWorker() {
    try {
      this.worker?.terminate();
    } catch {
      // Ignore termination errors; the next search creates a fresh worker.
    }
    this.worker = null;
    this.readyPromise = null;
  }

  // With a token, only cancel when the active search is that exact request;
  // a stale caller must not stop a newer search. No token never cancels
  // unless the caller explicitly forces it (engine rebuild paths).
  cancelCurrent(token = null, { force = false } = {}) {
    const active = this.active;
    if (!active || active.cancelled) return false;
    if (!token && !force) return false;
    if (token && active.token !== token) return false;
    active.cancelled = true;
    try {
      this.send('stop');
    } catch {
      this.terminateWorker();
      this.finishActive({ cancelled: true, lines: [...active.lines] });
      return true;
    }
    active.cancelTimer = setTimeout(() => {
      if (this.active === active) {
        this.terminateWorker();
        this.finishActive({ cancelled: true, timedOut: true, lines: [...active.lines] });
      }
    }, this.cancelTimeoutMs);
    return true;
  }

  search(request) {
    const id = this.nextId++;
    const run = async () => {
      if (request.token?.cancelled) return { id, cancelled: true };
      return this.searchNow({ ...request, id });
    };
    const result = this.tail.then(run, run);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async searchNow(request) {
    await this.ensureReady();
    if (request.token?.cancelled) return { id: request.id, cancelled: true };
    // Teaching hints always search at a fixed moderate strength (~0.5s),
    // independent of the AI difficulty level.
    const cfg = request.hint
      ? { movetime: 500, multipv: request.multipv || 8, skill: 20 }
      : LEVELS[request.level] || LEVELS[1];

    this.send('setoption name UCI_LimitStrength value false');
    this.send(`setoption name Skill Level value ${cfg.skill}`);
    this.send(`setoption name MultiPV value ${cfg.multipv}`);
    const readyGeneration = this.generation;
    const readyok = this.waitForLine((line) => line === 'readyok', this.initTimeoutMs, readyGeneration);
    this.send('isready');
    await readyok;
    if (this.generation !== readyGeneration) return { id: request.id, cancelled: true };
    if (request.token?.cancelled) return { id: request.id, cancelled: true };

    const started = performance.now();
    const completion = new Promise((resolve) => {
      this.active = {
        id: request.id,
        token: request.token || null,
        lines: [],
        resolve,
        cancelled: false,
        cancelTimer: null,
        searchTimer: null,
      };
    });
    const searchTimeoutMs = request.searchTimeoutMs || Math.max(15000, (cfg.movetime || 0) + 10000);
    this.active.searchTimer = setTimeout(() => {
      if (this.active?.id === request.id) {
        const lines = [...this.active.lines];
        this.terminateWorker();
        this.finishActive({ error: new Error('engine search timeout'), lines });
      }
    }, searchTimeoutMs);

    this.send(buildPositionCommand(request.initialFen, request.moves));
    this.send(buildGoCommand(cfg));
    const result = await completion;
    if (result.error) throw result.error;
    if (result.cancelled) return { id: request.id, cancelled: true, timedOut: result.timedOut === true };

    const candidates = parseCandidates(result.lines || []);
    let chosen;
    if (request.hint || request.level >= 3) {
      chosen = candidates.find((c) => c.move === result.bestmove) || candidates[0] || {
        move: result.bestmove,
        pv: [result.bestmove],
        score: { type: 'cp', value: 0 },
        multipv: 1,
      };
      chosen = { ...chosen, category: 'best', cooldownAfter: request.cooldown || 0 };
    } else {
      chosen = chooseCandidate(candidates, cfg, request.rng || Math.random, request.cooldown || 0);
    }
    return {
      id: request.id,
      cancelled: false,
      bestmove: result.bestmove,
      move: chosen.move,
      pv: chosen.pv || [chosen.move],
      score: chosen.score,
      category: chosen.category,
      cooldownAfter: chosen.cooldownAfter,
      candidates,
      elapsedMs: performance.now() - started,
    };
  }

  async retry() {
    // Finish the active search now; terminating the worker alone would leave
    // its promise pending until the cancel/search timeout fired.
    if (this.active) {
      const lines = [...this.active.lines];
      this.finishActive({ cancelled: true, lines });
    }
    // Reject pending init/ready waiters of the old worker now, instead of
    // leaving them to time out against (or resolve from) the new worker.
    this.rejectWaiters(new Error('engine worker restarted'));
    this.generation += 1;
    this.terminateWorker();
    this.failed = null;
    return this.ensureReady();
  }
}
