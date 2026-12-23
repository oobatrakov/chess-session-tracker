// Чистая логика: единый формат партии для Chess.com и Lichess, сводки, агрегаты.
// Без DOM и без сети — покрыта тестами.

export const MAX_GAMES = 1200;

// На сайте считаем только три контроля: Daily и Classical исключены.
export const TIME_CLASSES = ['bullet', 'blitz', 'rapid'];

export const CLASS_LABELS = {
  all: 'Все',
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
  daily: 'Daily',
  unknown: 'Другое',
};

export const OUTCOME_LABELS = {
  win: 'победа',
  loss: 'поражение',
  draw: 'ничья',
};

export const PERIODS = [
  { id: 'session', label: 'Сессия' },
  { id: '7d', label: '7 дней' },
  { id: '90d', label: '90 дней' },
];

export const PERIOD_DAYS = { '7d': 7, '90d': 90 };

const DRAW_RESULTS = new Set([
  'agreed',
  'repetition',
  'stalemate',
  'insufficient',
  '50move',
  'timevsinsufficient',
  'drawn',
]);

const WIN_RESULT = 'win';

export function normName(value) {
  return String(value ?? '').trim().toLowerCase();
}

/** 'win' | 'loss' | 'draw' | null из строки результата Chess.com. */
export function outcomeOf(result) {
  if (!result) return null;
  if (result === WIN_RESULT) return 'win';
  if (DRAW_RESULTS.has(result)) return 'draw';
  return 'loss';
}

export function toRating(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Достраивает историю рейтинга: для каждой партии считает ratingBefore и ratingDiff.
 * Если площадка дала точный ratingDiff (Lichess), он приоритетнее.
 * Партии должны идти по возрастанию времени; на выходе — тоже.
 */
export function withRatingHistory(games) {
  const sorted = [...(games ?? [])].sort((a, b) => a.endTime - b.endTime);
  const lastByClass = new Map();

  return sorted.map((game) => {
    const timeClass = game.timeClass;
    const provided = Number.isFinite(game.ratingDiff) ? game.ratingDiff : null;
    const previous = lastByClass.has(timeClass) ? lastByClass.get(timeClass) : null;

    let ratingBefore = null;
    if (game.myRating != null && provided != null) ratingBefore = game.myRating - provided;
    else if (game.myRating != null && previous != null) ratingBefore = previous;

    const diff =
      game.myRating != null && ratingBefore != null ? game.myRating - ratingBefore : provided;

    if (game.myRating != null) lastByClass.set(timeClass, game.myRating);

    return { ...game, ratingBefore, ratingDiff: diff };
  });
}

/** Объединяет партии без дублей, пересчитывает историю рейтинга и хранит последние MAX_GAMES. */
export function mergeGames(existing, incoming, { limit = MAX_GAMES } = {}) {
  const byId = new Map();
  const mergeOne = (previous, next) => {
    if (!previous) return next;
    const merged = { ...previous, ...next };
    if (next.accuracy == null && previous.accuracy != null) merged.accuracy = previous.accuracy;
    if (!next.opening && previous.opening) merged.opening = previous.opening;
    return merged;
  };
  for (const game of existing ?? []) {
    if (game?.id) byId.set(game.id, game);
  }
  for (const game of incoming ?? []) {
    if (!game?.id) continue;
    byId.set(game.id, mergeOne(byId.get(game.id), game));
  }
  return withRatingHistory([...byId.values()]).slice(-limit);
}

export function latestEndTime(games) {
  let latest = 0;
  for (const game of games ?? []) {
    if (game.endTime > latest) latest = game.endTime;
  }
  return latest;
}

function periodStart(period, nowSec, sinceEndTime) {
  if (period === '7d') return nowSec - 7 * 86400;
  if (period === '90d') return nowSec - 90 * 86400;
  return sinceEndTime;
}

/** Партии выбранного периода и контроля, по возрастанию времени. */
export function selectGames(games, options = {}) {
  const {
    period = 'session',
    timeClass = 'all',
    sinceEndTime = 0,
    nowSec = Math.floor(Date.now() / 1000),
  } = options;

  const from = periodStart(period, nowSec, sinceEndTime);

  return (games ?? [])
    .filter((game) => game.endTime > from)
    .filter((game) => timeClass === 'all' || game.timeClass === timeClass)
    .sort((a, b) => a.endTime - b.endTime);
}

/**
 * Сводка: W/L/D, разбивка по контролям и дельта рейтинга.
 * Для периода «сессия» якорь — рейтинг на старте сессии, для остальных — рейтинг перед первой партией окна.
 */
export function summarize(state, options = {}) {
  const { timeClass = 'all', period = 'session' } = options;
  const selected = selectGames(state.games ?? [], {
    period,
    timeClass,
    sinceEndTime: state.sinceEndTime ?? 0,
  });

  const buckets = new Map();
  let wins = 0;
  let losses = 0;
  let draws = 0;

  for (const game of selected) {
    if (game.outcome === 'win') wins += 1;
    else if (game.outcome === 'loss') losses += 1;
    else draws += 1;

    let bucket = buckets.get(game.timeClass);
    if (!bucket) {
      const anchorFromStats = state.anchors?.[game.timeClass] ?? null;
      bucket = {
        class: game.timeClass,
        games: 0,
        anchor: period === 'session' ? (anchorFromStats ?? game.ratingBefore ?? null) : (game.ratingBefore ?? null),
        current: null,
        delta: null,
      };
      buckets.set(game.timeClass, bucket);
    }

    bucket.games += 1;
    if (game.myRating != null) bucket.current = game.myRating;
  }

  const classes = [...buckets.values()].sort(
    (a, b) => TIME_CLASSES.indexOf(a.class) - TIME_CLASSES.indexOf(b.class),
  );
  for (const bucket of classes) {
    bucket.delta = bucket.current != null && bucket.anchor != null ? bucket.current - bucket.anchor : null;
  }

  return {
    period,
    timeClass,
    wins,
    losses,
    draws,
    total: selected.length,
    byClass: classes,
    rows: selected.slice().reverse(),
    last10: selected.slice(-10).reverse(),
  };
}

/**
 * Точка отсчёта живой статистики: record/last.date на старте сессии.
 * Нужна, потому что официальный архив Chess.com обновляется пачками, а /stats — быстрее.
 */
export function statsBaselineFrom(stats) {
  const records = {};
  const lastDate = {};
  for (const timeClass of TIME_CLASSES) {
    const row = stats?.[timeClass];
    records[timeClass] = {
      win: Math.max(0, Number(row?.record?.win) || 0),
      loss: Math.max(0, Number(row?.record?.loss) || 0),
      draw: Math.max(0, Number(row?.record?.draw) || 0),
    };
    lastDate[timeClass] = Math.max(0, Number(row?.lastDate) || 0);
  }
  return { records, lastDate };
}

/**
 * W/L/D текущей сессии для живого слоя.
 * Берём партии до момента baseline из уже загруженной истории и прибавляем
 * прирост официального record после baseline. Так новые партии видны сразу,
 * а те, что успели попасть в stats, но ещё не в архиве, не теряются.
 */
export function liveSessionCounts(state, stats) {
  if (!state || !stats || !state.liveStats) return null;
  const result = {};

  for (const timeClass of TIME_CLASSES) {
    const row = stats[timeClass];
    if (!row) continue;
    const baseline = state.liveStats.records?.[timeClass] ?? { win: 0, loss: 0, draw: 0 };
    const cutoff = Number(state.liveStats.lastDate?.[timeClass]) || 0;
    const base = { wins: 0, losses: 0, draws: 0 };

    if (cutoff > 0) {
      for (const game of state.games ?? []) {
        if (game.timeClass !== timeClass) continue;
        if (game.endTime <= (state.sinceEndTime ?? 0)) continue;
        if (game.endTime > cutoff) continue;
        if (game.outcome === 'win') base.wins += 1;
        else if (game.outcome === 'loss') base.losses += 1;
        else base.draws += 1;
      }
    }

    const wins = base.wins + Math.max(0, (row.record?.win ?? 0) - baseline.win);
    const losses = base.losses + Math.max(0, (row.record?.loss ?? 0) - baseline.loss);
    const draws = base.draws + Math.max(0, (row.record?.draw ?? 0) - baseline.draw);
    result[timeClass] = { wins, losses, draws, games: wins + losses + draws };
  }
  return result;
}

/**
 * Сбрасывает точку отсчёта сессии, сохраняя загруженную историю партий.
 * Якоря рейтинга — последний известный рейтинг по каждому контролю.
 */
export function restartSessionState(state, nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const anchors = {};
  for (const timeClass of TIME_CLASSES) {
    anchors[timeClass] = state?.anchors?.[timeClass] ?? null;
  }
  for (const game of state?.games ?? []) {
    if (game?.myRating != null && TIME_CLASSES.includes(game.timeClass)) {
      anchors[game.timeClass] = game.myRating;
    }
  }

  return {
    ...state,
    startedAt: nowMs,
    sinceEndTime: nowSec,
    anchors,
    liveStats: null,
    lastSyncAt: nowMs,
  };
}

/** Сумма длительности завершённых партий (секунды). */
export function totalPlayTime(games) {
  let total = 0;
  for (const game of games ?? []) {
    const seconds = Number(game?.duration);
    if (Number.isFinite(seconds) && seconds > 0) total += seconds;
  }
  return total;
}

/** Топ соперников: игры, В/П/Н, процент очков, средний рейтинг. */
export function aggregateOpponents(games, options = {}) {
  const { limit = 5, sortBy = 'games' } = typeof options === 'number' ? { limit: options } : options;
  const map = new Map();

  for (const game of games ?? []) {
    const name = game.opponent || '—';
    const key = normName(name);
    let entry = map.get(key);
    if (!entry) {
      entry = { name, games: 0, wins: 0, losses: 0, draws: 0, ratingSum: 0, ratingCount: 0 };
      map.set(key, entry);
    }
    entry.games += 1;
    if (game.outcome === 'win') entry.wins += 1;
    else if (game.outcome === 'loss') entry.losses += 1;
    else entry.draws += 1;
    if (game.opponentRating != null) {
      entry.ratingSum += game.opponentRating;
      entry.ratingCount += 1;
    }
  }

  const comparators = {
    games: (a, b) => b.games - a.games || b.score - a.score,
    rating: (a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0) || b.games - a.games,
    score: (a, b) => b.score - a.score || b.games - a.games,
  };
  const compare = comparators[sortBy] ?? comparators.games;

  return [...map.values()]
    .map((entry) => ({
      name: entry.name,
      games: entry.games,
      wins: entry.wins,
      losses: entry.losses,
      draws: entry.draws,
      avgRating: entry.ratingCount ? Math.round(entry.ratingSum / entry.ratingCount) : null,
      score: entry.games ? (entry.wins + entry.draws * 0.5) / entry.games : 0,
    }))
    .sort((a, b) => compare(a, b) || a.name.localeCompare(b.name, 'ru'))
    .slice(0, limit);
}

/** Топ дебютов: код ECO, название, игры и результат. */
export function aggregateOpenings(games, limit = 5) {
  const map = new Map();

  for (const game of games ?? []) {
    const opening = game.opening;
    const key = opening?.name ? `${opening.eco ?? '—'}|${opening.name}` : 'none';
    let entry = map.get(key);
    if (!entry) {
      entry = {
        eco: opening?.eco ?? null,
        name: opening?.name ?? null,
        games: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      };
      map.set(key, entry);
    }
    entry.games += 1;
    if (game.outcome === 'win') entry.wins += 1;
    else if (game.outcome === 'loss') entry.losses += 1;
    else entry.draws += 1;
  }

  return [...map.values()]
    .map((entry) => ({
      ...entry,
      score: entry.games ? (entry.wins + entry.draws * 0.5) / entry.games : 0,
    }))
    .sort((a, b) => {
      if (a.name == null && b.name != null) return 1;
      if (b.name == null && a.name != null) return -1;
      return b.games - a.games || b.score - a.score;
    })
    .slice(0, limit);
}

/** Точки для графика рейтинга (только партии с известным рейтингом). */
export function chartSeries(games) {
  return (games ?? [])
    .filter((game) => game.myRating != null)
    .map((game) => ({
      value: game.myRating,
      outcome: game.outcome,
      endTime: game.endTime,
      timeClass: game.timeClass,
      color: game.color,
      opponent: game.opponent,
      opponentRating: game.opponentRating,
      ratingDiff: game.ratingDiff,
      url: game.url,
    }));
}

/**
 * Список месяцев [год, месяц] от fromSec до toSec включительно (по возрастанию).
 * Идём назад от текущего месяца, поэтому текущий месяц попадает в список всегда,
 * а max ограничивает только глубину истории.
 */
export function monthsSince(fromSec, toSec = Math.floor(Date.now() / 1000), max = 6) {
  const safeTo = Number.isFinite(toSec) && toSec > 0 ? toSec : Math.floor(Date.now() / 1000);
  const safeFrom = Number.isFinite(fromSec) && fromSec > 0 ? Math.min(fromSec, safeTo) : safeTo - 7 * 86400;

  const start = new Date(safeFrom * 1000);
  const startIndex = start.getUTCFullYear() * 12 + start.getUTCMonth();

  const cursor = new Date(safeTo * 1000);
  cursor.setUTCDate(1);
  cursor.setUTCHours(0, 0, 0, 0);

  const months = [];
  while (months.length < max) {
    months.unshift([cursor.getUTCFullYear(), cursor.getUTCMonth() + 1]);
    if (cursor.getUTCFullYear() * 12 + cursor.getUTCMonth() <= startIndex) break;
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return months;
}
