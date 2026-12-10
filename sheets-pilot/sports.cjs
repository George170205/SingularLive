const {
  formatGameTime, formatSpanishDateUpper, getTeamName, isRainOrPostponed
} = require('../src/services/bsfBuilders');

const leagues = {
  LMP: { sportId: 17, leagueId: '132' },
  LMB: { sportId: 23, leagueId: '125' },
  LVBP: { sportId: 17, leagueId: '135' },
  MLB: { sportId: 1, leagueId: '103,104' },
  LIDOM: { sportId: 17, leagueId: '131' }
};
const limits = { overlay_7: 4, overlay_9: 5, overlay_2: 10, overlay_6: 8 };
const statsOrigin = 'https://statsapi.mlb.com';
const invalid = message => Object.assign(new Error(message), { status: 400 });

function inputs(query) {
  if (!query || Array.isArray(query) || typeof query !== 'object' ||
      Object.keys(query).some(key => !['league', 'overlay', 'period'].includes(key)) ||
      !Object.hasOwn(leagues, query.league) || !Object.hasOwn(limits, query.overlay) ||
      typeof query.period !== 'string') {
    throw invalid('Elige una de las ligas admitidas y una captura deportiva.');
  }
  const standing = query.overlay === 'overlay_2' || query.overlay === 'overlay_6';
  const { league, overlay, period } = query;
  if (standing) {
    if (!/^(19|20)\d{2}$/.test(period)) throw invalid('Escribe la temporada con cuatro dígitos.');
  } else {
    const date = new Date(period + 'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(period) || !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== period) throw invalid('Escribe una fecha válida (AAAA-MM-DD).');
  }
  return { league, overlay, period, standing };
}

function pad(rows, count, width) {
  return Array.from({ length: count }, (_, i) => rows[i] || Array(width).fill(''));
}

function gameTeams(game) {
  return [game.teams?.away?.team, game.teams?.home?.team].map(team => getTeamName(team || {}, 'short'));
}

function runs(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  return Number.isInteger(result) && result >= 0 && result <= 999 ? result : null;
}

function gamesForCapture(games, overlay) {
  return games.flatMap(game => {
    const [away, home] = gameTeams(game);
    if (!away || !home) return [];
    const state = game.status || {};
    const originalStatus = String(state.detailedState || '');
    const suspended = isRainOrPostponed(game);
    const label = /Cancel/i.test(originalStatus) ? 'CANCELADO'
      : /Suspend/i.test(originalStatus) ? 'SUSPENDIDO' : 'POSPUESTO';
    if (overlay === 'overlay_9') {
      return [[away + ' EN ' + home, suspended ? label : formatGameTime(game.gameDate, 'BOTH')]];
    }
    if (suspended) return [[away, '', home, '', label]];
    if (state.abstractGameState !== 'Final' && !/^(final|game over|completed early)$/i.test(originalStatus)) return [];
    const awayScore = runs(game.teams?.away?.score ?? game.linescore?.teams?.away?.runs);
    const homeScore = runs(game.teams?.home?.score ?? game.linescore?.teams?.home?.runs);
    return awayScore !== null && homeScore !== null ? [[away, awayScore, home, homeScore, 'VS']] : [];
  });
}

function standingsForCapture(records, withPoints) {
  const teams = records.flatMap(group => Array.isArray(group.teamRecords) ? group.teamRecords : []);
  const unique = new Map(teams.filter(row => row.team?.id).map(row => [row.team.id, row]));
  const rank = row => Number(row.winningPercentage) || 0;
  return [...unique.values()].sort((left, right) => rank(right) - rank(left)).flatMap(row => {
    const name = getTeamName(row.team, 'standing');
    if (!name) return [];
    const stats = [name, row.wins, row.losses, row.winningPercentage, row.gamesBack || '—'];
    if (withPoints) stats.push(row.points);
    return [stats.map(value => String(value ?? ''))];
  });
}

function sportsSource({ fetchFn = fetch, now = () => new Date() } = {}) {
  return async query => {
    const { league, overlay, period, standing } = inputs(query);
    const { sportId, leagueId } = leagues[league];
    const params = new URLSearchParams(standing
      ? { leagueId, season: period, standingsTypes: 'regularSeason', hydrate: 'team' }
      : { sportId: String(sportId), leagueId, date: period, hydrate: 'team,linescore' });
    const url = new URL('/api/v1/' + (standing ? 'standings' : 'schedule'), statsOrigin);
    url.search = params.toString();
    let data;
    try {
      const response = await fetchFn(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      data = await response.json();
      if (!Array.isArray(data?.[standing ? 'records' : 'dates'])) throw new Error('Respuesta sin datos');
    } catch {
      throw Object.assign(new Error('La API deportiva no respondió correctamente. Se conserva la captura.'), { status: 502 });
    }
    const rows = standing ? standingsForCapture(data.records, overlay === 'overlay_2')
      : gamesForCapture(data.dates.flatMap(day => Array.isArray(day.games) ? day.games : []), overlay);
    const limit = limits[overlay];
    const width = { overlay_2: 6, overlay_6: 5, overlay_7: 5, overlay_9: 2 }[overlay];
    const blocks = rows.length ? [
      ...(overlay === 'overlay_9' ? [{ row: 3, rows: [[formatSpanishDateUpper(period)]] }] : []),
      { row: overlay === 'overlay_9' ? 6 : 3, rows: pad(rows, limit, width) }
    ] : [];
    return { overlay, league, period, total: rows.length, loaded: Math.min(rows.length, limit), blocks,
      source: 'MLB Stats API', fetchedAt: now().toISOString(),
      missingPoints: overlay === 'overlay_2' && rows.slice(0, limit).some(row => row[5] === '') };
  };
}

module.exports = { sportsSource };
