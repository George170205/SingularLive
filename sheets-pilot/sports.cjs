const { createHash } = require('node:crypto');
const {
  buildOverlay8GameDetailPayload, formatDurationMinutes, formatGameTime, formatIntWithCommas,
  formatSpanishDateUpper, getTeamName, isRainOrPostponed
} = require('../src/services/bsfBuilders');
const { imports, loadExpansion } = require('./sports-expansion.cjs');

const leagues = {
  LMP: { sportId: 17, leagueId: '132' },
  LMB: { sportId: 23, leagueId: '125' },
  LVBP: { sportId: 17, leagueId: '135' },
  MLB: { sportId: 1, leagueId: '103,104' },
  LIDOM: { sportId: 17, leagueId: '131' },
  LBPRC: { sportId: 17, leagueId: '133' }
};
const limits = { overlay_7: 4, overlay_9: 5, overlay_2: 10, overlay_6: 8 };
const statsOrigin = 'https://statsapi.mlb.com';
const invalid = message => Object.assign(new Error(message), { status: 400 });
const unavailable = () => Object.assign(
  new Error('La API deportiva no respondió correctamente. Se conserva la captura.'), { status: 502 });

function inputs(query) {
  if (!query || Array.isArray(query) || typeof query !== 'object' ||
      Object.keys(query).some(key => !['league', 'overlay', 'period', 'gamePk'].includes(key)) ||
      !Object.hasOwn(leagues, query.league) || (!Object.hasOwn(limits, query.overlay) && query.overlay !== 'overlay_8') ||
      typeof query.period !== 'string') {
    throw invalid('Elige una de las ligas admitidas y una captura deportiva.');
  }
  const standing = query.overlay === 'overlay_2' || query.overlay === 'overlay_6';
  const { league, overlay, period } = query;
  const gamePk = query.gamePk;
  if (gamePk !== undefined && (overlay !== 'overlay_8' || !Number.isSafeInteger(gamePk) || gamePk <= 0)) {
    throw invalid('Selecciona un juego de la lista.');
  }
  if (standing) {
    if (!/^(19|20)\d{2}$/.test(period)) throw invalid('Escribe la temporada con cuatro dígitos.');
  } else {
    const date = new Date(period + 'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(period) || !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== period) throw invalid('Escribe una fecha válida (AAAA-MM-DD).');
  }
  return { league, overlay, period, standing, gamePk };
}

function pad(rows, count, width) {
  return Array.from({ length: count }, (_, i) => rows[i] || Array(width).fill(''));
}

function teamLabel(team = {}, league, style = 'short') {
  if (league === 'LBPRC' || style === 'official') {
    return team.name || team.teamName || getTeamName(team, 'short');
  }
  return getTeamName(team, style);
}

function gameTeams(game, league, style) {
  return [game.teams?.away?.team, game.teams?.home?.team].map(team => teamLabel(team, league, style));
}

function runs(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  return Number.isInteger(result) && result >= 0 && result <= 999 ? result : null;
}

function gamesForCapture(games, overlay, league) {
  return games.flatMap(game => {
    const [away, home] = gameTeams(game, league);
    if (!away || !home) return [];
    const state = game.status || {};
    const originalStatus = String(state.detailedState || '');
    const suspended = isRainOrPostponed(game);
    const label = /Cancel/i.test(originalStatus) ? 'CANCELADO'
      : /Suspend/i.test(originalStatus) ? 'SUSPENDIDO' : 'POSPUESTO';
    const clubs = [game.teams?.away?.team?.id, game.teams?.home?.team?.id];
    if (overlay === 'overlay_9') {
      return [{ cells: [away + ' EN ' + home, suspended ? label : formatGameTime(game.gameDate, 'BOTH')], clubs }];
    }
    if (suspended) return [{ cells: [away, '', home, '', label], clubs }];
    if (state.abstractGameState !== 'Final' && !/^(final|game over|completed early)$/i.test(originalStatus)) return [];
    const awayScore = runs(game.teams?.away?.score ?? game.linescore?.teams?.away?.runs);
    const homeScore = runs(game.teams?.home?.score ?? game.linescore?.teams?.home?.runs);
    return awayScore !== null && homeScore !== null ? [{ cells: [away, awayScore, home, homeScore, 'VS'], clubs }] : [];
  });
}

function standingsForCapture(records, withPoints, league) {
  const teams = records.flatMap(group => Array.isArray(group.teamRecords) ? group.teamRecords : []);
  const unique = new Map(teams.filter(row => row.team?.id).map(row => [row.team.id, row]));
  const rank = row => Number(row.winningPercentage) || 0;
  return [...unique.values()].sort((left, right) => rank(right) - rank(left)).flatMap(row => {
    const name = teamLabel(row.team, league, 'standing');
    if (!name) return [];
    const stats = [name, row.wins, row.losses, row.winningPercentage, row.gamesBack || '—'];
    if (withPoints) stats.push(row.points);
    return [{ cells: stats.map(value => String(value ?? '')), clubs: [row.team.id] }];
  });
}

function scoreboard(game, feed) {
  const lines = feed.liveData?.linescore?.teams;
  const box = feed.liveData?.boxscore?.teams;
  return ['away', 'home'].map(side => runs(lines?.[side]?.runs ?? game.teams?.[side]?.score ??
    box?.[side]?.teamStats?.batting?.runs));
}

function decisionLines(feed) {
  const choices = feed.liveData?.decisions || {};
  const teams = feed.liveData?.boxscore?.teams;
  return [['PG', choices.winner], ['PD', choices.loser], ['SV', choices.save]].flatMap(([label, person]) => {
    const key = 'ID' + person?.id;
    const box = teams?.away?.players?.[key] || teams?.home?.players?.[key];
    const full = String(person?.fullName || box?.person?.fullName || '').trim();
    if (!person?.id || !full) return [];
    const [first, ...rest] = full.split(/\s+/);
    const name = (rest.length ? first[0] + '. ' + rest.join(' ') : first).toUpperCase();
    const pitching = box?.seasonStats?.pitching;
    const record = label === 'SV' && pitching?.saves != null ? String(pitching.saves)
      : label !== 'SV' && pitching?.wins != null && pitching?.losses != null
        ? pitching.wins + '-' + pitching.losses : '';
    return [[label, '- ' + name + (record ? ' (' + record + ')' : '')]];
  });
}

function venueLine(game, feed) {
  const venue = feed.gameData?.venue?.name || game.venue?.name;
  const rawInfo = feed.liveData?.boxscore?.info;
  const info = Array.isArray(rawInfo) ? rawInfo : [];
  const attendance = feed.gameData?.gameInfo?.attendance ??
    info.find(item => /^Att$/i.test(item.label))?.value?.replace(/[^\d]/g, '');
  const duration = feed.gameData?.gameInfo?.gameDurationMinutes ??
    info.find(item => /^T$/i.test(item.label))?.value;
  const note = [];
  if (venue) note.push('ESTADIO- ' + venue.toUpperCase().replace(/^ESTADIO\s+/u, ''));
  if (attendance !== undefined && attendance !== '' && Number.isFinite(Number(attendance))) {
    note.push('A- ' + formatIntWithCommas(Number(attendance)));
  }
  if (typeof duration === 'string' && /^\d{1,2}:\d{2}$/.test(duration)) note.push('D- ' + duration);
  else if (Number(duration) > 0) note.push('D- ' + formatDurationMinutes(duration));
  return [...note.join('  ')].slice(0, 110).join('');
}

function highlights(value) {
  const lines = value.split('\n');
  const selected = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const pair = [lines[i].trim(), lines[i + 1]];
    if (pair[0] && [...selected.concat(pair).join('\n')].length <= 240) selected.push(...pair);
  }
  return selected.join('\n');
}

function sportsSource({ fetchFn = fetch, now = () => new Date() } = {}) {
  async function read(apiPath, params) {
    const url = new URL(apiPath, statsOrigin);
    if (params) url.search = params.toString();
    try {
      const response = await fetchFn(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } catch {
      throw unavailable();
    }
  }
  async function logoAssets(slots, { allowSvg = false } = {}) {
    const ids = [...new Set(slots.map(([, id]) => id).filter(id => Number.isSafeInteger(id) && id > 0))];
    const icons = await Promise.all(ids.map(async id => {
      const url = 'https://midfield.mlbstatic.com/v1/team/' + id + '/spots/256';
      try {
        const response = await fetchFn(new URL(url), { redirect: 'error', signal: AbortSignal.timeout(4500) });
        if (response.ok && response.headers.get('content-type') === 'image/png') {
          const bytes = await response.arrayBuffer();
          const hash = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
          // El CDN devuelve una imagen genérica incluso para equipos sin logo.
          if (bytes.byteLength && !hash.startsWith('4963dfc5710e')) return [id, url];
        }
      } catch { /* Los datos deportivos siguen disponibles si el logo no responde. */ }
      if (allowSvg) {
        const svg = 'https://www.mlbstatic.com/team-logos/' + id + '.svg';
        try {
          const response = await fetchFn(new URL(svg), { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(4500) });
          if (response.ok && response.headers.get('content-type')?.startsWith('image/svg+xml')) return [id, svg];
        } catch { /* La fila permanece disponible sin escudo. */ }
      }
      return [id, ''];
    }));
    const byId = new Map(icons);
    return Object.fromEntries(slots.map(([key, id]) => [key, byId.get(id) || '']));
  }
  return async query => {
    if (query && typeof query === 'object' && !Array.isArray(query) && Object.hasOwn(imports, query.overlay) &&
        Object.hasOwn(leagues, query.league) && typeof query.period === 'string') {
      const { overlay, league, period } = query;
      const meta = { overlay, league, period, source: 'MLB Stats API', fetchedAt: now().toISOString() };
      return loadExpansion(query, meta, { leagues, read, teamLabel, invalid, unavailable, fetchFn, logoAssets });
    }
    const { league, overlay, period, standing, gamePk } = inputs(query);
    const { sportId, leagueId } = leagues[league];
    const params = new URLSearchParams(standing
      ? { leagueId, season: period, standingsTypes: 'regularSeason', hydrate: 'team' }
      : { sportId: String(sportId), leagueId, date: period, hydrate: 'team,linescore,venue' });
    const data = await read('/api/v1/' + (standing ? 'standings' : 'schedule'), params);
    if (!Array.isArray(data?.[standing ? 'records' : 'dates'])) throw unavailable();
    const games = standing ? [] : data.dates.flatMap(day => Array.isArray(day.games) ? day.games : []);
    const meta = { overlay, league, period, source: 'MLB Stats API', fetchedAt: now().toISOString() };
    if (overlay === 'overlay_8') {
      if (gamePk === undefined) {
        return { ...meta, games: games.filter(game => Number.isSafeInteger(game.gamePk)).map(game => {
          const [away, home] = gameTeams(game, league, 'official');
          return { gamePk: game.gamePk, away, home, status: game.status?.detailedState || '',
            score: scoreboard(game, {}), time: formatGameTime(game.gameDate, 'America/Tijuana') };
        }) };
      }
      const game = games.find(item => item.gamePk === gamePk);
      if (!game) throw invalid('El juego ya no figura en la fecha y liga seleccionadas. Vuelve a buscarlo.');
      const feed = await read('/api/v1.1/game/' + gamePk + '/feed/live');
      if (feed?.gamePk !== gamePk || !feed.gameData || !feed.liveData) throw unavailable();
      const [awayRuns, homeRuns] = scoreboard(game, feed);
      if ((feed.gameData.status?.abstractGameState || game.status?.abstractGameState) === 'Preview' ||
          awayRuns === null || homeRuns === null) {
        return { ...meta, gamePk, loaded: 0, total: 0, blocks: [], reason: 'El partido aún no tiene marcador disponible.' };
      }
      if (!feed.liveData.plays?.allPlays?.length && feed.liveData.boxscore?.teams) {
        try { feed.playByPlay = await read('/api/v1/game/' + gamePk + '/playByPlay'); }
        catch { /* Los destacados del boxscore siguen disponibles. */ }
      }
      const formatted = buildOverlay8GameDetailPayload({ feed });
      const teams = gameTeams(game, league);
      const away = league === 'LBPRC' ? teams[0] : formatted['Equipo 1'] || teams[0];
      const home = league === 'LBPRC' ? teams[1] : formatted['Equipo 2'] || teams[1];
      if (!away || !home) throw unavailable();
      const selected = decisionLines(feed);
      const venue = venueLine(game, feed);
      const awayHighlights = highlights(formatted['Description izquierda']);
      const homeHighlights = highlights(formatted['Descipcion derecha']);
      const images = await logoAssets([
        ['ImgEquipo 1', game.teams?.away?.team?.id], ['ImgEquipo 2', game.teams?.home?.team?.id]
      ]);
      return { ...meta, gamePk, images, game: { away, home, score: [awayRuns, homeRuns] }, total: 1, loaded: 1,
        missing: [!venue && 'estadio', !selected.length && 'decisiones', !awayHighlights && 'destacados del visitante',
          !homeHighlights && 'destacados del local'].filter(Boolean),
        blocks: [
          { row: 3, column: 2, rows: [[away, awayRuns, awayHighlights], [home, homeRuns, homeHighlights]] },
          { row: 7, column: 2, rows: [[selected.map(item => item[0]).join('\n'), selected.map(item => item[1]).join('\n')]] },
          { row: 10, column: 2, rows: [[venue]] }
        ] };
    }
    const entries = standing ? standingsForCapture(data.records, overlay === 'overlay_2', league)
      : gamesForCapture(games, overlay, league);
    const rows = entries.map(entry => entry.cells);
    const limit = limits[overlay];
    const width = { overlay_2: 6, overlay_6: 5, overlay_7: 5, overlay_9: 2 }[overlay];
    const blocks = rows.length ? [
      ...(overlay === 'overlay_9' ? [{ row: 3, rows: [[formatSpanishDateUpper(period)]] }] : []),
      { row: overlay === 'overlay_9' ? 6 : 3, rows: pad(rows, limit, width) }
    ] : [];
    const slots = overlay === 'overlay_6'
      ? Array.from({ length: limit }, (_, i) => [i === 0 ? 'Img 1' : 'img ' + (i + 1), entries[i]?.clubs[0]])
      : standing ? [] : Array.from({ length: limit * 2 }, (_, i) =>
        ['img' + (i + 1), entries[Math.floor(i / 2)]?.clubs[i % 2]]);
    return { ...meta, images: rows.length ? await logoAssets(slots) : {}, total: rows.length, loaded: Math.min(rows.length, limit), blocks,
      missingPoints: overlay === 'overlay_2' && rows.slice(0, limit).some(row => row[5] === '') };
  };
}

module.exports = { sportsSource };
