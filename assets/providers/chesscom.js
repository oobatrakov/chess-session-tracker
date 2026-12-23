// Провайдер Chess.com: публичный API, CORS открыт.

import { fetchHead, fetchJson, fetchText } from '../http.js';
import { TIME_CLASSES, monthsSince, normName, outcomeOf, toRating } from '../session.js';

export const id = 'chesscom';
export const label = 'Chess.com';
export const classes = ['bullet', 'blitz', 'rapid'];

const API = 'https://api.chess.com/pub';
const segment = (value) => encodeURIComponent(String(value).trim());

// Причина окончания партии по результату игрока.
const TERMINATION_BY_RESULT = {
  resigned: 'resign',
  timeout: 'time',
  checkmated: 'mate',
  abandoned: 'abandon',
  agreed: 'draw',
  repetition: 'draw',
  stalemate: 'draw',
  insufficient: 'draw',
  '50move': 'draw',
  timevsinsufficient: 'draw',
  win: 'win',
};

export function terminationOf(result) {
  return TERMINATION_BY_RESULT[result] ?? 'other';
}

function toAccuracy(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 100 ? Math.round(number * 10) / 10 : null;
}

/**
 * Название дебюта из ссылки Chess.com:
 * .../openings/Reti-Opening-Kings-Indian-Attack-2...d6-3.Bg2 -> "Reti Opening Kings Indian Attack"
 */
export function openingNameFromUrl(url) {
  if (!url) return null;
  try {
    const slug = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    if (!slug) return null;
    const parts = slug.split('-').filter(Boolean);
    const cut = parts.findIndex((part) => /^\d/.test(part));
    const words = cut === -1 ? parts : parts.slice(0, cut);
    return words.join(' ') || null;
  } catch {
    return null;
  }
}

/** ECO-код и название дебюта из PGN (Chess.com кладёт их в заголовки). */
export function openingFromPgn(pgn) {
  if (!pgn) return null;
  const eco = /\[ECO "([^"]+)"\]/.exec(pgn)?.[1] ?? null;
  const url = /\[ECOUrl "([^"]+)"\]/.exec(pgn)?.[1] ?? null;
  const name = openingNameFromUrl(url);
  if (!name) return null;
  return { eco, name };
}

/**
 * Длительность live-партии из PGN: Chess.com кладёт StartTime/EndTime и даты.
 * Возвращает секунды или null, если времени нет или оно подозрительное.
 */
export function durationFromPgn(pgn) {
  if (!pgn) return null;

  const readTime = (name) => {
    const match = new RegExp(`\\[${name} "(\\d{2}):(\\d{2}):(\\d{2})"\\]`).exec(pgn);
    return match ? match.slice(1).map(Number) : null;
  };
  const readDate = (name) => {
    const match = new RegExp(`\\[${name} "(\\d{4})[.](\\d{2})[.](\\d{2})"\\]`).exec(pgn);
    return match ? match.slice(1).map(Number) : null;
  };

  const startTime = readTime('StartTime') ?? readTime('UTCTime');
  const endTime = readTime('EndTime');
  const startDate = readDate('UTCDate') ?? readDate('Date');
  const endDate = readDate('EndDate') ?? startDate;
  if (!startTime || !endTime || !startDate) return null;

  const toEpoch = (date, time) => Date.UTC(date[0], date[1] - 1, date[2], time[0], time[1], time[2]) / 1000;
  const duration = toEpoch(endDate, endTime) - toEpoch(startDate, startTime);
  return duration > 0 && duration < 6 * 3600 ? duration : null;
}

/** Контроль времени из PGN: 60 -> bullet, 300 -> blitz, 600 -> rapid. Daily/classical не нужны. */
export function timeClassFromTimeControl(value) {
  if (!value || value.includes('/')) return null;
  const base = Number(String(value).split(/[+-]/)[0]);
  if (!Number.isFinite(base) || base <= 0) return null;
  if (base < 180) return 'bullet';
  if (base < 600) return 'blitz';
  if (base < 1800) return 'rapid';
  return null;
}

function pgnHeader(game, name) {
  return new RegExp(`\\[${name} "([^"]*)"\\]`).exec(game)?.[1] ?? '';
}

function pgnTimestamp(date, time) {
  if (!date || !time) return null;
  const [year, month, day] = date.split('.').map(Number);
  const [hours, minutes, seconds] = time.split(':').map(Number);
  if (![year, month, day, hours, minutes, seconds].every(Number.isFinite)) return null;
  const value = Date.UTC(year, month - 1, day, hours, minutes, seconds);
  return Number.isFinite(value) ? Math.floor(value / 1000) : null;
}

function pgnLinkUuid(link) {
  if (!link) return '';
  try {
    return new URL(link).pathname.split('/').filter(Boolean).pop() ?? '';
  } catch {
    return '';
  }
}

function pgnTermination(game, outcome) {
  if (outcome === 'win') return 'win';
  if (outcome === 'draw') return 'draw';
  const text = pgnHeader(game, 'Termination').toLowerCase();
  if (text.includes('time')) return 'time';
  if (text.includes('resign')) return 'resign';
  if (text.includes('checkmate')) return 'mate';
  if (text.includes('abandon')) return 'abandon';
  return 'other';
}

/**
 * Разбирает многопартийный PGN Chess.com. Нужен как быстрый источник свежих
 * партий: JSON-архив может отставать, а PGN-выгрузка обновляется отдельно.
 */
export function parsePgnGames(pgn, username) {
  if (!pgn) return [];
  const me = normName(username);
  const games = [];
  const chunks = String(pgn).split(/(?=\[Event ")/).filter((chunk) => chunk.startsWith('[Event "'));

  for (const chunk of chunks) {
    const variant = pgnHeader(chunk, 'Variant');
    if (variant && variant.toLowerCase() !== 'standard') continue;

    const timeClass = timeClassFromTimeControl(pgnHeader(chunk, 'TimeControl'));
    if (!TIME_CLASSES.includes(timeClass)) continue;

    const white = pgnHeader(chunk, 'White');
    const black = pgnHeader(chunk, 'Black');
    const side = normName(white) === me ? 'white' : normName(black) === me ? 'black' : null;
    if (!side) continue;

    const result = pgnHeader(chunk, 'Result');
    const outcome = result === '1/2-1/2'
      ? 'draw'
      : result === '1-0'
        ? side === 'white' ? 'win' : 'loss'
        : result === '0-1'
          ? side === 'black' ? 'win' : 'loss'
          : null;
    if (!outcome) continue;

    const endDay = pgnHeader(chunk, 'EndDate') || pgnHeader(chunk, 'UTCDate');
    const endClock = pgnHeader(chunk, 'EndTime') || pgnHeader(chunk, 'UTCTime');
    const endTime = pgnTimestamp(endDay, endClock);
    if (!endTime) continue;

    const startDay = pgnHeader(chunk, 'UTCDate') || pgnHeader(chunk, 'Date');
    const startClock = pgnHeader(chunk, 'UTCTime') || pgnHeader(chunk, 'StartTime');
    const startTime = pgnTimestamp(startDay, startClock);
    const link = pgnHeader(chunk, 'Link');
    const uuid = pgnLinkUuid(link);

    const mine = side === 'white'
      ? { username: white, rating: pgnHeader(chunk, 'WhiteElo') }
      : { username: black, rating: pgnHeader(chunk, 'BlackElo') };
    const theirs = side === 'white'
      ? { username: black, rating: pgnHeader(chunk, 'BlackElo') }
      : { username: white, rating: pgnHeader(chunk, 'WhiteElo') };

    games.push({
      id: `cc:${uuid || endTime}`,
      url: link,
      endTime,
      startTime,
      duration: durationFromPgn(chunk) ?? (startTime && endTime > startTime ? endTime - startTime : null),
      timeClass,
      rated: pgnHeader(chunk, 'Rated') !== '0',
      color: side,
      outcome,
      myRating: toRating(mine.rating),
      ratingDiff: null,
      opponent: theirs.username || '—',
      opponentRating: toRating(theirs.rating),
      opponentResult: pgnHeader(chunk, 'Termination'),
      opening: openingFromPgn(chunk),
      accuracy: null,
      termination: pgnTermination(chunk, outcome),
      source: id,
    });
  }

  return games.sort((a, b) => a.endTime - b.endTime);
}

const pgnCache = new Map();

async function getPgnMonth(username, year, month, { signal } = {}) {
  const url = `${API}/player/${segment(username)}/games/${year}/${String(month).padStart(2, '0')}/pgn`;
  const key = `${segment(username)}:${year}-${month}`;
  const cached = pgnCache.get(key);
  let version = '';
  try {
    const head = await fetchHead(url, { signal });
    version = head.lastModified || head.etag || '';
  } catch {
    /* HEAD не обязателен: без него просто скачаем PGN. */
  }
  if (cached && version && cached.version === version) return cached.games;

  let text;
  try {
    text = await fetchText(url, { signal });
  } catch (error) {
    if (error?.status === 404) {
      pgnCache.set(key, { version, games: [] });
      return [];
    }
    throw error;
  }
  const games = parsePgnGames(text, username);
  pgnCache.set(key, { version, games });
  return games;
}

/** Свежие партии Chess.com из PGN за диапазон дней. */
export async function getFreshGames(username, { fromSec, toSec, signal } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const start = fromSec ?? nowSec - 3 * 86400;
  const end = toSec ?? nowSec;
  const months = monthsSince(start, end, 13);
  const games = [];
  for (const [year, month] of months) {
    games.push(...(await getPgnMonth(username, year, month, { signal })));
  }
  return games.filter((game) => game.endTime >= start && game.endTime <= end).sort((a, b) => a.endTime - b.endTime);
}

export function normalizeGame(raw, username) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.rules !== 'chess') return null;

  const me = normName(username);
  const side =
    normName(raw.white?.username) === me ? 'white' : normName(raw.black?.username) === me ? 'black' : null;
  if (!side) return null;

  const endTime = Number(raw.end_time);
  if (!Number.isFinite(endTime) || endTime <= 0) return null;

  const rawStart = Number(raw.start_time);
  const startTime = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : null;
  const duration = startTime != null && endTime > startTime ? endTime - startTime : durationFromPgn(raw.pgn);

  const mine = raw[side] ?? {};
  const theirs = raw[side === 'white' ? 'black' : 'white'] ?? {};
  const outcome = outcomeOf(mine.result);
  if (!outcome) return null;

  const timeClass = typeof raw.time_class === 'string' ? raw.time_class : 'unknown';
  if (!TIME_CLASSES.includes(timeClass)) return null;

  return {
    id: `cc:${raw.uuid ?? raw.url ?? endTime}`,
    url: typeof raw.url === 'string' ? raw.url : '',
    endTime,
    startTime,
    duration,
    timeClass,
    rated: raw.rated !== false,
    color: side,
    outcome,
    myRating: toRating(mine.rating),
    ratingDiff: null,
    opponent: String(theirs.username ?? '—'),
    opponentRating: toRating(theirs.rating),
    opponentResult: String(theirs.result ?? ''),
    opening: openingFromPgn(raw.pgn),
    accuracy: toAccuracy(raw.accuracies?.[side]),
    termination: terminationOf(mine.result),
    source: id,
  };
}

export async function getProfile(username, options = {}) {
  const player = await fetchJson(`${API}/player/${segment(username)}`, options);
  return {
    username: player.username ?? String(username).trim(),
    displayName: player.name || player.username || String(username).trim(),
    avatar: typeof player.avatar === 'string' ? player.avatar : '',
    profileUrl: player.url || `https://www.chess.com/member/${segment(username)}`,
  };
}

export async function getStats(username, options = {}) {
  const stats = await fetchJson(`${API}/player/${segment(username)}/stats`, options);
  const result = {};
  for (const timeClass of classes) {
    const row = stats?.[`chess_${timeClass}`];
    result[timeClass] = {
      record: {
        win: Math.max(0, Number(row?.record?.win) || 0),
        loss: Math.max(0, Number(row?.record?.loss) || 0),
        draw: Math.max(0, Number(row?.record?.draw) || 0),
      },
      rating: toRating(row?.last?.rating),
      lastDate: Math.max(0, Number(row?.last?.date) || 0),
    };
  }
  return result;
}

export async function getRatings(username, options = {}) {
  const stats = await getStats(username, options);
  const ratings = {};
  for (const timeClass of classes) {
    ratings[timeClass] = stats[timeClass]?.rating ?? null;
  }
  return ratings;
}

/** Партии за диапазон: Chess.com отдаёт их по месяцам. */
export async function getGames(username, { fromSec, toSec, signal } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const months = monthsSince(fromSec ?? nowSec - 7 * 86400, toSec ?? nowSec, 13);
  const games = [];

  for (const [year, month] of months) {
    const url = `${API}/player/${segment(username)}/games/${year}/${String(month).padStart(2, '0')}`;
    let data;
    try {
      data = await fetchJson(url, { signal });
    } catch (error) {
      if (error?.status === 404) continue; // пустой месяц
      throw error;
    }
    for (const raw of data?.games ?? []) {
      const game = normalizeGame(raw, username);
      if (game) games.push(game);
    }
  }

  return games;
}

/** Партия, в которой пользователь должен сделать ход (Chess.com отдаёт только daily). */
export async function getCurrentGame(username, options = {}) {
  try {
    const data = await fetchJson(`${API}/player/${segment(username)}/games/to-move`, options);
    const game = data?.games?.[0];
    if (!game) return null;
    // В ответе to-move нет имён игроков — только ссылка и дедлайн хода.
    return {
      url: typeof game.url === 'string' ? game.url : '',
      opponent: '',
      timeClass: 'daily',
      color: null,
    };
  } catch {
    return null;
  }
}
