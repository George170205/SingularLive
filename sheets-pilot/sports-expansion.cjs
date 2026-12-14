const { translatePositionEs } = require('../src/services/bsfBuilders');

const photoBase = 'https://img.mlbstatic.com/mlb-photos/image/upload/w_426,q_auto:best/v1/people/';
function portraitUrl(id, source) {
  if (!Number.isSafeInteger(id) || id <= 0 || !['67', 'milb'].includes(source)) throw new Error('Retrato inválido.');
  return photoBase + id + '/headshot/' + source + '/current.png';
}

function validPortrait(url) {
  if (url === photoBase + 'generic/headshot/67/current.png') return true;
  const match = url.match(/\/(\d+)\/headshot\/(67|milb)\/current\.png$/);
  return Boolean(match && Number.isSafeInteger(Number(match[1])) && Number(match[1]) > 0 &&
    url === portraitUrl(Number(match[1]), match[2]));
}

async function findPortrait(id, fetchFn, unavailable) {
  for (const source of ['67', 'milb']) {
    const url = portraitUrl(id, source);
    let response;
    try {
      response = await fetchFn(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(5000) });
    } catch { throw unavailable(); }
    if (response.status === 404) continue;
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw unavailable();
    return { url, label: source === '67' ? 'Foto de MLB' : 'Foto de MiLB' };
  }
  return { url: photoBase + 'generic/headshot/67/current.png', label: 'Sin retrato disponible. Se usará la silueta de MLB.' };
}

const imports = {
  overlay_1: 'player', overlay_3: 'comparison', overlay_4: 'standouts', overlay_5: 'playoffs',
  overlay_10: 'awards', overlay_11: 'leaders', overlay_12: 'leaders', overlay_13: 'veterans',
  overlay_14: 'awards', overlay_15: 'veterans', overlay_16: 'veterans'
};
const awardCodes = new Set(['ALMOY', 'NLMOY', 'ALMVP', 'NLMVP', 'ALCY', 'NLCY', 'ALROY', 'NLROY', 'ALGG', 'NLGG']);
const leaderMetrics = {
  H: ['hitting', 'hits'], HR: ['hitting', 'homeRuns'], CP: ['hitting', 'rbi'],
  K: ['pitching', 'strikeOuts'], SV: ['pitching', 'saves']
};
const hitting = [['Juegos', 'gamesPlayed'], ['Turnos', 'atBats'], ['Hits', 'hits'], ['Jonrones', 'homeRuns'],
  ['Impulsadas', 'rbi'], ['Anotadas', 'runs'], ['Robos', 'stolenBases'], ['AVG', 'avg'], ['OBP', 'obp'], ['OPS', 'ops']];
const pitching = [['Juegos', 'gamesPlayed'], ['Inicios', 'gamesStarted'], ['Ganados', 'wins'], ['Perdidos', 'losses'],
  ['Salvados', 'saves'], ['Entradas', 'inningsPitched'], ['Ponches', 'strikeOuts'], ['Bases por bolas', 'baseOnBalls'],
  ['PCLA', 'era'], ['WHIP', 'whip']];

const list = value => Array.isArray(value) ? value : [];
const nameOf = person => person?.fullName || person?.nameFirstLast || person?.lastFirstName || '';
const str = value => value == null ? '' : String(value);
function block(row, count, width, rows, column = 1) {
  return { row, column, rows: Array.from({ length: count }, (_, i) =>
    rows[i]?.map(str) || Array(width).fill('')) };
}

function validateExtra(query, leagues, invalid) {
  const { overlay, league, period, otherLeague, category, group, player, personId, award } = query;
  const mode = imports[overlay];
  const props = {
    player: ['group', 'player', 'personId'], comparison: ['otherLeague'], standouts: ['group'],
    playoffs: [], awards: ['award'], leaders: ['category'], veterans: []
  }[mode];
  if (!/^(19|20)\d{2}$/.test(period) || Object.keys(query).some(k => !['overlay', 'league', 'period', ...props].includes(k))) {
    throw invalid('Los parámetros deben corresponder a la pestaña y a una temporada de cuatro dígitos.');
  }
  if ((mode === 'comparison' && (!Object.hasOwn(leagues, otherLeague) || league === otherLeague)) ||
      (mode === 'playoffs' && league !== 'LMB') || (mode === 'awards' && (league !== 'MLB' || !awardCodes.has(award))) ||
      (mode === 'leaders' && !Object.hasOwn(leaderMetrics, category))) {
    throw invalid('Revisa la liga y las opciones indicadas en el cuadro de carga.');
  }
  if ((mode === 'player' || mode === 'standouts') && !['hitting', 'pitching'].includes(group)) {
    throw invalid('Indica B para bateo o P para pitcheo.');
  }
  if (mode === 'player' && (typeof player !== 'string' || !player.trim() || player.length > 100 ||
      (personId !== undefined && (!Number.isSafeInteger(personId) || personId <= 0)))) {
    throw invalid('Escribe el nombre de un jugador y elige un resultado de la búsqueda.');
  }
}

function ageInSeason(birthDate, season, fetchedAt) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate ?? '')) return null;
  const reference = [fetchedAt.slice(0, 10), season + '-12-31'].sort()[0];
  const age = Number(reference.slice(0, 4)) - Number(birthDate.slice(0, 4)) -
    Number(reference.slice(5) < birthDate.slice(5));
  return age >= 15 && age <= 85 ? age : null;
}

async function loadExpansion(query, meta, { leagues, read, teamLabel, invalid, unavailable, fetchFn, logoAssets }) {
  validateExtra(query, leagues, invalid);
  const { overlay, league, period, otherLeague, category, group, player, personId, award } = query;
  const cfg = leagues[league];
  const inLeague = (split, config) => config.leagueId.split(',').includes(str(split.league?.id)) ||
    (config.sportId === 1 && split.league?.id == null && Number(split.sport?.id) === 1);
  const outcome = (total, loaded, blocks, extra) => ({ ...meta, total, loaded, blocks: loaded ? blocks : [], ...extra });
  async function portraits(picks) {
    return Object.fromEntries(await Promise.all(picks.map(async ([key, id]) => {
      if (!Number.isSafeInteger(id) || id < 1) return [key, ''];
      try {
        const photo = await findPortrait(id, fetchFn, unavailable);
        return [key, photo.url.includes('/generic/') ? '' : photo.url];
      } catch { return [key, '']; }
    })));
  }
  const rosterTeamName = team => teamLabel(team, league, 'standing');
  const stats = async (leagueCode, groupName, sortStat, playerPool = 'QUALIFIED') => {
    const config = leagues[leagueCode];
    const data = await read('/api/v1/stats', new URLSearchParams({
      stats: 'season', group: groupName, sportId: str(config.sportId), leagueId: config.leagueId,
      season: period, sortStat, order: 'desc', playerPool, limit: '30'
    }));
    if (!Array.isArray(data?.stats)) throw unavailable();
    return data.stats.flatMap(s => list(s.splits)).filter(s => str(s.season) === period && inLeague(s, config) &&
      nameOf(s.player) && s.stat?.[sortStat] != null);
  };
  const toLeaders = (splits, metric) => splits.map(s => [nameOf(s.player), s.stat[metric]]);
  switch (imports[overlay]) {
    case 'player': {
      const match = await read('/api/v1/people/search', new URLSearchParams({ names: player, sportIds: str(cfg.sportId) }));
      const players = list(match?.people).filter(p => Number.isSafeInteger(p.id) && nameOf(p)).slice(0, 15);
      if (!personId) return { ...meta, players: players.map(p => ({ id: p.id, name: nameOf(p),
        position: p.primaryPosition?.abbreviation || '' })) };
      if (!players.some(p => p.id === personId)) throw invalid('El jugador ya no figura en los resultados de búsqueda.');
      const hydrate = 'stats(group=[' + group + '],type=[season],sportId=' + cfg.sportId + ',season=' + period + ')';
      const detail = await read('/api/v1/people/' + personId, new URLSearchParams({ hydrate }));
      const person = list(detail?.people).find(p => p.id === personId);
      const splits = list(person?.stats).flatMap(s => list(s.splits))
        .filter(s => str(s.season) === period && inLeague(s, cfg) && s.stat);
      const aggregate = splits.find(s => !s.team);
      if (splits.length > 1 && !aggregate) return outcome(0, 0, [],
        { reason: 'La API devuelve estadísticas separadas por equipo y carece de total para este jugador.' });
      const split = aggregate || splits[0];
      if (!split) return outcome(0, 0, [], { reason: 'El jugador carece de estadísticas para la liga, modalidad y temporada elegidas.' });
      const team = split.team ? rosterTeamName(split.team) : '';
      const rows = (group === 'hitting' ? hitting : pitching).filter(([, key]) => split.stat[key] != null)
        .map(([label, key]) => [label, split.stat[key]]);
      return outcome(rows.length, rows.length, [block(3, 1, 1, [[team]]), block(6, 10, 2, rows)],
        { summary: nameOf(person) + ' · ' + rows.length + ' estadísticas',
          photo: rows.length ? await findPortrait(personId, fetchFn, unavailable) : null });
    }
    case 'comparison': {
      const [left, right] = await Promise.all([stats(league, 'hitting', 'hits'), stats(otherLeague, 'hitting', 'hits')]);
      if (!left.length || !right.length) return outcome(0, 0, [],
        { reason: 'Faltan líderes de hits en uno de los dos lados para la temporada elegida.' });
      return outcome(left.length + right.length, Math.min(left.length, 8) + Math.min(right.length, 8), [
        block(3, 10, 2, toLeaders(left.slice(0, 8), 'hits')),
        block(15, 10, 2, toLeaders(right.slice(0, 8), 'hits'))
      ], { summary: 'Hits · ' + league + ' (izquierda) y ' + otherLeague + ' (derecha)',
        images: await portraits([['Img_Roel_Ramirez', left[0].player.id]]) });
    }
    case 'standouts': {
      const metrics = group === 'hitting'
        ? [['OPS', 'ops'], ['H', 'hits'], ['HR', 'homeRuns'], ['CP', 'rbi'], ['CA', 'runs']]
        : [['PCLA', 'era'], ['INN', 'inningsPitched'], ['K', 'strikeOuts'], ['BB', 'baseOnBalls'], ['SV', 'saves']];
      const splits = await stats(league, group, group === 'hitting' ? 'ops' : 'strikeOuts');
      const rows = splits.slice(0, 4).map(s => [
        nameOf(s.player), metrics.filter(([, key]) => s.stat[key] != null)
          .map(([label, key]) => label + ' ' + s.stat[key]).join(' · ')
      ]);
      return outcome(splits.length, rows.length, [block(3, 4, 2, rows)],
        { summary: group === 'hitting' ? 'Bateo · líderes por OPS' : 'Pitcheo · líderes por ponches' });
    }
    case 'playoffs': {
      const standings = await read('/api/v1/standings', new URLSearchParams({
        leagueId: cfg.leagueId, season: period, standingsTypes: 'regularSeason', hydrate: 'team,division'
      }));
      const slots = [222, 223].flatMap(id => {
        const division = list(standings?.records).find(r => Number(r.division?.id) === id);
        return [7, 8].map(rank => list(division?.teamRecords).find(t => Number(t.divisionRank) === rank));
      });
      if (slots.some(t => !t?.team)) return outcome(0, 0, [],
        { reason: 'Faltan posiciones 7 u 8 de las zonas Norte y Sur de LMB.' });
      const rows = slots.map(team => [
        team.divisionRank + ' ' + teamLabel(team.team, league),
        [team.wins != null && team.losses != null && (team.wins + '-' + team.losses),
          team.divisionGamesBack != null && ('JV ' + team.divisionGamesBack),
          team.runDifferential != null && ('DIF ' + team.runDifferential)].filter(Boolean).join('  ')
      ]);
      const logos = await logoAssets(slots.map((team, index) => [index, team.team.id]), { allowSvg: true });
      return outcome(4, 4, [block(3, 4, 2, rows)], {
        summary: 'Norte y Sur · posiciones 7 y 8',
        teamLogos: slots.map((_, index) => logos[index])
      });
    }
    case 'awards': {
      const data = await read('/api/v1/awards/' + award + '/recipients');
      if (!Array.isArray(data?.awards)) throw unavailable();
      const recipients = data.awards.filter(a => a.id === award && nameOf(a.player) &&
        /^(19|20)\d{2}$/.test(str(a.season)) && Number(a.season) <= Number(period))
        .sort((a, b) => Number(b.season) - Number(a.season));
      const limit = overlay === 'overlay_10' ? 3 : 10;
      const picks = recipients.slice(0, limit);
      const teamIds = [...new Set(picks.map(a => a.team?.id).filter(Number.isSafeInteger))];
      const teams = teamIds.length ? await read('/api/v1/teams', new URLSearchParams({ teamIds: teamIds.join(',') })) : {};
      const teamLookup = new Map(list(teams?.teams).map(t => [t.id, t]));
      const rows = picks.map(a => {
        const team = teamLookup.get(a.team?.id) || a.team;
        if (overlay === 'overlay_14') return [a.season, nameOf(a.player),
          translatePositionEs(a.player?.primaryPosition?.abbreviation || ''), team?.abbreviation || team?.name || ''];
        return [nameOf(a.player), [a.season + ' · ' + (a.name || award), team?.name].filter(Boolean).join('\n')];
      });
      return outcome(recipients.length, rows.length, [block(3, limit, overlay === 'overlay_10' ? 2 : 4, rows)],
        { summary: award + ' · premiados oficiales hasta ' + period,
          images: await portraits(overlay === 'overlay_10'
            ? ['Image 1', 'Imagen2', 'Imagen 3'].map((key, i) => [key, picks[i]?.player?.id])
            : [['Img_Roel_Ramirez', picks[0]?.player?.id]]) });
    }
    case 'leaders': {
      const [groupName, key] = leaderMetrics[category];
      const splits = await stats(league, groupName, key);
      const rows = toLeaders(splits.slice(0, 10), key);
      return outcome(splits.length, rows.length, [block(overlay === 'overlay_11' ? 3 : 6, 10, 2, rows)],
        { summary: 'Líderes de ' + category + ' · ' + period,
          images: await portraits([[overlay === 'overlay_11' ? 'Img' : 'Img_Roel_Ramirez', splits[0]?.player?.id]]) });
    }
    case 'veterans': {
      const result = await read('/api/v1/teams', new URLSearchParams({
        sportId: str(cfg.sportId), leagueId: cfg.leagueId, season: period
      }));
      const clubs = list(result?.teams).filter(team => Number.isSafeInteger(team.id));
      const entries = [];
      for (let i = 0; i < clubs.length; i += 8) {
        const batch = await Promise.all(clubs.slice(i, i + 8).map(async team => {
          const data = await read('/api/v1/teams/' + team.id + '/roster',
            new URLSearchParams({ rosterType: 'active', season: period, hydrate: 'person' }));
          if (!Array.isArray(data?.roster)) throw unavailable();
          return data.roster.filter(item => Number.isSafeInteger(item.person?.id)).map(item => ({ ...item, team }));
        }));
        entries.push(...batch.flat());
      }
      const players = new Map(entries.map(item => [item.person.id, item]));
      const eligible = [...players.values()].flatMap(item => {
        const name = nameOf(item.person);
        const age = ageInSeason(item.person.birthDate, period, meta.fetchedAt);
        return name && age != null ? [{ id: item.person.id, name, age, team: item.team,
          position: translatePositionEs(item.position?.abbreviation || '') }] : [];
      }).sort((a, b) => b.age - a.age || a.name.localeCompare(b.name, 'es'));
      const leading = eligible.slice(0, 10);
      const blocks = overlay === 'overlay_16'
        ? [block(3, 10, 2, leading.map(p => [p.name, p.position])),
          block(3, 10, 1, leading.map(p => [p.age]), 4)]
        : [block(3, 10, 3, leading.map(p => [p.name, rosterTeamName(p.team), p.age]))];
      return outcome(eligible.length, leading.length, blocks, { summary: 'Veteranos de los rósters activos',
        images: overlay === 'overlay_13' ? {} : await portraits([['Img_Roel_Ramirez', leading[0]?.id]]) });
    }
  }
}

module.exports = { validPortrait, imports, loadExpansion };
