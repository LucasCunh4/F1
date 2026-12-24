// Módulo central único de pontuação, status de chegada, volta mais rápida,
// critérios oficiais de desempate da F1 e estatísticas derivadas.
// Compartilhado entre Cloudflare Worker (Durable Object) e Frontend (sem duplicação).

import { DRIVERS_2025, TEAMS_BY_ID, enrichDriverWithTeam } from './grid-2025.mjs';

export const RACE_POINTS_TABLE = Object.freeze([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]);
export const FASTEST_LAP_BONUS = 1;
export const FASTEST_LAP_MAX_POSITION = 10;
export const GRID_SIZE = 20;

export const RACE_STATUSES = Object.freeze(['FINISHED', 'DNF', 'DSQ', 'DNS']);

export const DEFAULT_SCORING_CONFIG = Object.freeze({
  format: 'MAIN_RACE',
  sprintEnabled: false,
  fastestLapPointEnabled: true,
  racePoints: RACE_POINTS_TABLE,
  fastestLapBonus: FASTEST_LAP_BONUS,
  fastestLapMaxPosition: FASTEST_LAP_MAX_POSITION
});

export function createEmptyPositionCounts(maxPos = GRID_SIZE) {
  const counts = {};
  for (let pos = 1; pos <= maxPos; pos += 1) {
    counts[pos] = 0;
  }
  return counts;
}

export function normalizeFastestLapTime(raw) {
  if (raw === null || raw === undefined) return null;
  let cleaned = String(raw).trim();
  if (!cleaned) return null;
  const lowered = cleaned.toLowerCase();
  if (lowered === 'null' || lowered === 'none' || lowered === 'n/a' || cleaned === '-' || cleaned === '—') {
    return null;
  }
  cleaned = cleaned.replace(',', '.').replace(/\s+/g, '');
  if (cleaned.length > 16) {
    cleaned = cleaned.slice(0, 16);
  }
  return cleaned || null;
}

/**
 * Calcula a pontuação oficial de um piloto em uma Corrida Principal.
 * Regras:
 * - FINISHED: pontua conforme tabela (1º=25 ... 10º=1, 11º+=0).
 * - DNF / DSQ / DNS: 0 pontos base e 0 pontos extras.
 * - Volta mais rápida: +1 ponto adicional apenas se config.fastestLapPointEnabled !== false,
 *   status === 'FINISHED' e finishPosition entre 1 e 10.
 * - Registro estatístico da volta mais rápida (e tempo): preservado mesmo sem ponto extra,
 *   EXCETO em caso de DSQ (desclassificação invalida o registro da volta mais rápida).
 */
export function calculateDriverRacePoints(entry, config = DEFAULT_SCORING_CONFIG) {
  const status = String(entry.status || 'FINISHED').toUpperCase();
  if (!RACE_STATUSES.includes(status)) {
    throw new Error(`Status de corrida inválido: ${status}`);
  }

  const finishPosition = Number(entry.finishPosition ?? entry.finish_position);
  if (!Number.isInteger(finishPosition) || finishPosition < 1 || finishPosition > GRID_SIZE) {
    throw new Error(`Posição final inválida: ${finishPosition}`);
  }

  const rawQualifying = entry.qualifyingPosition ?? entry.qualifying_position ?? null;
  let qualifyingPosition = null;
  if (rawQualifying !== null && rawQualifying !== undefined && rawQualifying !== '') {
    const parsedQ = Number(rawQualifying);
    if (!Number.isInteger(parsedQ) || parsedQ < 1 || parsedQ > GRID_SIZE) {
      throw new Error(`Posição de classificação inválida: ${rawQualifying}`);
    }
    qualifyingPosition = parsedQ;
  }

  const flPointEnabled = config?.fastestLapPointEnabled !== false;
  const rawFastestLap = Boolean(entry.fastestLap ?? entry.fastest_lap);
  // Em caso de DSQ, a volta mais rápida não é registrada nem para estatística individual.
  const recordedFastestLap = status === 'DSQ' ? false : rawFastestLap;
  const fastestLapTime = recordedFastestLap
    ? normalizeFastestLapTime(entry.fastestLapTime ?? entry.fastest_lap_time)
    : null;
  const rawBestLapTime = normalizeFastestLapTime(entry.bestLapTime ?? entry.best_lap_time);
  const bestLapTime = rawBestLapTime || fastestLapTime || null;

  const pointsTable = config?.racePoints || RACE_POINTS_TABLE;
  const maxFlPos = config?.fastestLapMaxPosition ?? FASTEST_LAP_MAX_POSITION;
  const flBonusValue = flPointEnabled ? (config?.fastestLapBonus ?? FASTEST_LAP_BONUS) : 0;

  let basePoints = 0;
  let fastestLapPoints = 0;

  if (status === 'FINISHED') {
    basePoints = finishPosition <= pointsTable.length ? pointsTable[finishPosition - 1] : 0;
    if (flPointEnabled && flBonusValue > 0 && recordedFastestLap && finishPosition >= 1 && finishPosition <= maxFlPos) {
      fastestLapPoints = flBonusValue;
    }
  }

  return {
    qualifyingPosition,
    finishPosition,
    status,
    basePoints,
    fastestLap: recordedFastestLap,
    fastestLapTime,
    bestLapTime,
    fastestLapPoints,
    totalPoints: basePoints + fastestLapPoints
  };
}

/**
 * Compara dois pilotos seguindo os critérios oficiais de desempate da Fórmula 1:
 * 1. Maior pontuação total.
 * 2. Maior número de vitórias (1º lugar com status FINISHED).
 * 3. Maior número de 2ºs lugares, depois 3ºs lugares, sucessivamente até o 20º lugar.
 */
export function compareStandingsEntries(a, b) {
  if (b.totalPoints !== a.totalPoints) {
    return b.totalPoints - a.totalPoints;
  }
  for (let pos = 1; pos <= GRID_SIZE; pos += 1) {
    const countB = b.positionCounts?.[pos] || 0;
    const countA = a.positionCounts?.[pos] || 0;
    if (countB !== countA) {
      return countB - countA;
    }
  }
  if ((b.racesFinished || 0) !== (a.racesFinished || 0)) {
    return (b.racesFinished || 0) - (a.racesFinished || 0);
  }
  return (a.gridIndex ?? 99) - (b.gridIndex ?? 99);
}

export function explainTieBreak(higher, lower) {
  if (!higher || !lower || higher.totalPoints !== lower.totalPoints) {
    return null;
  }
  for (let pos = 1; pos <= GRID_SIZE; pos += 1) {
    const countH = higher.positionCounts?.[pos] || 0;
    const countL = lower.positionCounts?.[pos] || 0;
    if (countH !== countL) {
      return pos === 1
        ? `Desempate: ${countH}×${countL} em vitórias (1º)`
        : `Desempate: ${countH}×${countL} em ${pos}ºs lugares`;
    }
  }
  return null;
}

/**
 * Gera a classificação completa dos 20 pilotos do campeonato, derivada integralmente dos resultados.
 */
export function computeChampionshipStandings({
  drivers = DRIVERS_2025,
  teams = [],
  participants = [],
  raceResults = [],
  racePositions = [],
  scoringConfig = DEFAULT_SCORING_CONFIG
}) {
  const teamsMap = teams.length
    ? Object.fromEntries(teams.map((t) => [t.id, {
        ...t,
        primaryColor: t.primaryColor || t.primary_color,
        secondaryColors: Array.isArray(t.secondaryColors)
          ? t.secondaryColors
          : (typeof t.secondary_colors === 'string' ? JSON.parse(t.secondary_colors) : [])
      }]))
    : TEAMS_BY_ID;

  const hasExplicitResultsList = Array.isArray(raceResults);
  const activeResultIds = new Set(
    (raceResults || [])
      .filter((r) => (r.processingStatus || r.processing_status || 'CONFIRMED') === 'CONFIRMED')
      .map((r) => r.id)
  );
  const participantsByDriver = new Map();
  for (const participant of participants) {
    const dId = participant.driverId || participant.driver_id;
    if (dId && (participant.status || 'ACTIVE') === 'ACTIVE') {
      participantsByDriver.set(dId, participant);
    }
  }

  const rowsByDriver = new Map();
  drivers.forEach((rawDriver, index) => {
    const driver = enrichDriverWithTeam(rawDriver, teamsMap);
    const participant = participantsByDriver.get(driver.id) || null;
    const isHuman = Boolean(participant);
    const displayName = isHuman ? (participant.photoName || participant.photo_name || participant.name) : driver.name;
    rowsByDriver.set(driver.id, {
      driverId: driver.id,
      code: driver.code,
      carNumber: driver.carNumber,
      driverName: driver.name,
      displayName,
      nationality: isHuman ? 'Brasil' : driver.nationality,
      flag: isHuman ? '🇧🇷' : driver.flag,
      teamId: driver.teamId,
      teamName: driver.teamName,
      teamColor: driver.teamColor,
      available: driver.available,
      isParticipant: isHuman,
      participantId: participant?.id || null,
      participantName: isHuman ? displayName : null,
      photoName: isHuman ? displayName : null,
      gridIndex: index,
      totalPoints: 0,
      wins: 0,
      podiums: 0,
      poles: 0,
      fastestLaps: 0,
      racesDisputed: 0,
      racesFinished: 0,
      dnfDsqCount: 0,
      bestFinish: null,
      positionCounts: createEmptyPositionCounts()
    });
  });

  for (const pos of racePositions) {
    const resultId = pos.raceResultId || pos.race_result_id;
    if (hasExplicitResultsList && !activeResultIds.has(resultId)) continue;

    const driverId = pos.driverId || pos.driver_id;
    const row = rowsByDriver.get(driverId);
    if (!row) continue;

    const computed = calculateDriverRacePoints(pos, scoringConfig);
    if (computed.qualifyingPosition === 1) {
      row.poles += 1;
    }
    if (computed.status !== 'DNS') {
      row.racesDisputed += 1;
    }
    if (computed.fastestLap) {
      row.fastestLaps += 1;
    }

    row.totalPoints += computed.totalPoints;

    if (computed.status === 'FINISHED') {
      row.racesFinished += 1;
      row.positionCounts[computed.finishPosition] += 1;
      if (computed.finishPosition === 1) row.wins += 1;
      if (computed.finishPosition <= 3) row.podiums += 1;
      if (row.bestFinish === null || computed.finishPosition < row.bestFinish) {
        row.bestFinish = computed.finishPosition;
      }
    } else if (computed.status === 'DNF' || computed.status === 'DSQ') {
      row.dnfDsqCount += 1;
    }
  }

  const sorted = Array.from(rowsByDriver.values()).sort(compareStandingsEntries);
  const leaderPoints = sorted[0]?.totalPoints || 0;

  return sorted.map((entry, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const next = idx < sorted.length - 1 ? sorted[idx + 1] : null;
    const tieNote =
      entry.totalPoints > 0 || entry.racesDisputed > 0
        ? explainTieBreak(entry, next) || (prev ? explainTieBreak(prev, entry) : null)
        : null;

    return {
      ...entry,
      position: idx + 1,
      gapToLeader: idx === 0 ? 0 : leaderPoints - entry.totalPoints,
      tieBreakNote: tieNote
    };
  });
}

/**
 * Gera a classificação oficial de Construtores (10 equipes de 2025),
 * derivada exclusivamente dos mesmos resultados oficiais e critérios FIA de desempate.
 */
export function computeConstructorStandings({
  drivers = DRIVERS_2025,
  teams = [],
  participants = [],
  raceResults = [],
  racePositions = [],
  scoringConfig = DEFAULT_SCORING_CONFIG
}) {
  const driverStandings = computeChampionshipStandings({
    drivers,
    teams,
    participants,
    raceResults,
    racePositions,
    scoringConfig
  });

  const teamsList = teams.length
    ? teams.map((t, index) => ({
        id: t.id,
        name: t.name,
        primaryColor: t.primaryColor || t.primary_color || '#888888',
        gridIndex: index
      }))
    : Object.values(TEAMS_BY_ID).map((t, index) => ({
        id: t.id,
        name: t.name,
        primaryColor: t.primaryColor,
        gridIndex: index
      }));

  const rowsByTeam = new Map();
  for (const team of teamsList) {
    rowsByTeam.set(team.id, {
      teamId: team.id,
      teamName: team.name,
      teamColor: team.primaryColor,
      gridIndex: team.gridIndex,
      totalPoints: 0,
      wins: 0,
      podiums: 0,
      poles: 0,
      fastestLaps: 0,
      racesFinished: 0,
      racesDisputed: 0,
      positionCounts: createEmptyPositionCounts(),
      drivers: []
    });
  }

  for (const row of driverStandings) {
    const teamRow = rowsByTeam.get(row.teamId);
    if (!teamRow) continue;
    teamRow.totalPoints += row.totalPoints;
    teamRow.wins += row.wins;
    teamRow.podiums += row.podiums;
    teamRow.poles += row.poles;
    teamRow.fastestLaps += row.fastestLaps;
    teamRow.racesFinished += row.racesFinished;
    teamRow.racesDisputed = Math.max(teamRow.racesDisputed, row.racesDisputed);
    for (let pos = 1; pos <= GRID_SIZE; pos += 1) {
      teamRow.positionCounts[pos] += row.positionCounts[pos] || 0;
    }
    teamRow.drivers.push({
      driverId: row.driverId,
      driverName: row.driverName,
      displayName: row.displayName,
      isParticipant: row.isParticipant,
      participantName: row.participantName,
      points: row.totalPoints
    });
  }

  const sorted = Array.from(rowsByTeam.values()).sort(compareStandingsEntries);
  const leaderPoints = sorted[0]?.totalPoints || 0;

  return sorted.map((entry, idx) => {
    const prev = idx > 0 ? sorted[idx - 1] : null;
    const next = idx < sorted.length - 1 ? sorted[idx + 1] : null;
    const tieNote =
      entry.totalPoints > 0 || entry.racesDisputed > 0
        ? explainTieBreak(entry, next) || (prev ? explainTieBreak(prev, entry) : null)
        : null;

    return {
      ...entry,
      position: idx + 1,
      gapToLeader: idx === 0 ? 0 : leaderPoints - entry.totalPoints,
      tieBreakNote: tieNote
    };
  });
}

function summarizeEntries(entries) {
  const positionCounts = createEmptyPositionCounts();
  let racesDisputed = 0;
  let racesFinished = 0;
  let wins = 0;
  let podiums = 0;
  let polePositions = 0;
  let totalPoints = 0;
  let fastestLaps = 0;
  let dnfCount = 0;
  let dsqCount = 0;
  let dnsCount = 0;
  let finishSum = 0;
  let bestFinish = null;
  let worstFinish = null;

  for (const item of entries) {
    if (item.qualifyingPosition === 1) {
      polePositions += 1;
    }
    if (item.status !== 'DNS') {
      racesDisputed += 1;
    } else {
      dnsCount += 1;
    }

    if (item.fastestLap && item.status !== 'DSQ') {
      fastestLaps += 1;
    }

    totalPoints += item.totalPoints;

    if (item.status === 'FINISHED') {
      racesFinished += 1;
      finishSum += item.finishPosition;
      positionCounts[item.finishPosition] += 1;
      if (item.finishPosition === 1) wins += 1;
      if (item.finishPosition <= 3) podiums += 1;
      if (bestFinish === null || item.finishPosition < bestFinish) {
        bestFinish = item.finishPosition;
      }
      if (worstFinish === null || item.finishPosition > worstFinish) {
        worstFinish = item.finishPosition;
      }
    } else if (item.status === 'DNF') {
      dnfCount += 1;
    } else if (item.status === 'DSQ') {
      dsqCount += 1;
    }
  }

  const averageFinishPosition = racesFinished > 0
    ? Number((finishSum / racesFinished).toFixed(2))
    : null;

  const winPercentage = racesDisputed > 0
    ? Number(((wins / racesDisputed) * 100).toFixed(1))
    : 0;

  const podiumPercentage = racesDisputed > 0
    ? Number(((podiums / racesDisputed) * 100).toFixed(1))
    : 0;

  return {
    participations: entries.length,
    racesDisputed,
    racesFinished,
    wins,
    podiums,
    polePositions,
    totalPoints,
    averageFinishPosition,
    bestFinish,
    worstFinish,
    dnfCount,
    dsqCount,
    dnsCount,
    dnfDsqCount: dnfCount + dsqCount,
    fastestLaps,
    winPercentage,
    podiumPercentage,
    positionCounts
  };
}

/**
 * Calcula estatísticas individuais completas APENAS para pilotos vinculados a participantes humanos.
 * Todos os números são derivados dinamicamente das corridas registradas no banco.
 */
export function computeParticipantStatistics({
  participantId = null,
  driverId = null,
  drivers = DRIVERS_2025,
  teams = [],
  participants = [],
  circuits = [],
  rounds = [],
  raceResults = [],
  racePositions = [],
  circuitId = null,
  scoringConfig = DEFAULT_SCORING_CONFIG
}) {
  const activeParticipants = participants.filter((p) => (p.status || 'ACTIVE') === 'ACTIVE');
  const participant = activeParticipants.find((p) =>
    (participantId && p.id === participantId) ||
    (driverId && (p.driverId || p.driver_id) === driverId)
  );

  // Regra de negócio 6.3: Apenas pilotos associados a participantes humanos geram perfis estatísticos individuais.
  if (!participant) {
    return null;
  }

  const targetDriverId = participant.driverId || participant.driver_id;
  const teamsMap = teams.length
    ? Object.fromEntries(teams.map((t) => [t.id, {
        ...t,
        primaryColor: t.primaryColor || t.primary_color
      }]))
    : TEAMS_BY_ID;

  const rawDriver = drivers.find((d) => d.id === targetDriverId);
  if (!rawDriver) return null;
  const driver = enrichDriverWithTeam(rawDriver, teamsMap);

  const circuitsMap = new Map(circuits.map((c) => [c.id, c]));
  const roundsMap = new Map(rounds.map((r) => [r.id, r]));
  const resultsByRound = new Map();
  for (const res of raceResults) {
    resultsByRound.set(res.roundId || res.round_id, res);
  }

  const positionsByResultAndDriver = new Map();
  for (const pos of racePositions) {
    const rId = pos.raceResultId || pos.race_result_id;
    const dId = pos.driverId || pos.driver_id;
    if (dId === targetDriverId) {
      positionsByResultAndDriver.set(rId, pos);
    }
  }

  const sortedRounds = [...rounds].sort(
    (a, b) => (a.sortOrder ?? a.sort_order ?? a.roundNumber ?? a.round_number ?? 0) -
              (b.sortOrder ?? b.sort_order ?? b.roundNumber ?? b.round_number ?? 0)
  );

  let cumulativePoints = 0;
  const chronologicalHistory = [];

  for (const round of sortedRounds) {
    const result = resultsByRound.get(round.id);
    if (!result) continue;
    const rawPos = positionsByResultAndDriver.get(result.id);
    if (!rawPos) continue;

    const computed = calculateDriverRacePoints(rawPos, scoringConfig);
    cumulativePoints += computed.totalPoints;

    const cId = round.circuitId || round.circuit_id;
    const circuit = circuitsMap.get(cId) || null;
    const positionsDelta =
      computed.status === 'FINISHED' && computed.qualifyingPosition !== null
        ? computed.qualifyingPosition - computed.finishPosition
        : null;

    chronologicalHistory.push({
      roundId: round.id,
      roundNumber: round.roundNumber ?? round.round_number,
      raceDate: round.raceDate ?? round.race_date ?? result.date ?? null,
      circuitId: cId,
      circuitSlug: circuit?.slug || cId,
      shortName: circuit?.shortName || circuit?.short_name || circuit?.grandPrix || circuit?.grand_prix || circuit?.name || 'Etapa',
      circuitName: circuit?.name || 'Circuito',
      grandPrix: circuit?.grandPrix || circuit?.grand_prix || circuit?.name || 'Etapa',
      country: circuit?.country || '',
      flag: circuit?.flag || '🏁',
      qualifyingPosition: computed.qualifyingPosition,
      finishPosition: computed.finishPosition,
      status: computed.status,
      basePoints: computed.basePoints,
      fastestLap: computed.fastestLap,
      fastestLapTime: computed.fastestLapTime,
      bestLapTime: computed.bestLapTime || computed.fastestLapTime || null,
      fastestLapPoints: computed.fastestLapPoints,
      totalPoints: computed.totalPoints,
      cumulativePoints,
      positionsDelta
    });
  }

  const buildFastestLapRecords = (list) => list
    .filter((item) => item.fastestLap && item.status !== 'DSQ')
    .map((item) => ({
      roundId: item.roundId,
      roundNumber: item.roundNumber,
      raceDate: item.raceDate,
      circuitId: item.circuitId,
      shortName: item.shortName,
      grandPrix: item.grandPrix,
      flag: item.flag,
      fastestLapTime: item.fastestLapTime || item.bestLapTime || null
    }));

  const buildPersonalBestLapRecords = (list) => list
    .filter((item) => Boolean(item.bestLapTime) && item.status !== 'DNS')
    .map((item) => ({
      roundId: item.roundId,
      roundNumber: item.roundNumber,
      raceDate: item.raceDate,
      circuitId: item.circuitId,
      shortName: item.shortName,
      grandPrix: item.grandPrix,
      flag: item.flag,
      bestLapTime: item.bestLapTime,
      isRaceFastestLap: Boolean(item.fastestLap && item.status !== 'DSQ')
    }));

  const overall = {
    ...summarizeEntries(chronologicalHistory),
    fastestLapRecords: buildFastestLapRecords(chronologicalHistory),
    personalBestLapRecords: buildPersonalBestLapRecords(chronologicalHistory)
  };

  // Estatísticas agrupadas por circuito disputado ou cadastrado
  const entriesByCircuit = new Map();
  for (const entry of chronologicalHistory) {
    if (!entriesByCircuit.has(entry.circuitId)) {
      entriesByCircuit.set(entry.circuitId, []);
    }
    entriesByCircuit.get(entry.circuitId).push(entry);
  }

  const circuitsSummary = [];
  for (const [cId, list] of entriesByCircuit.entries()) {
    const circuit = circuitsMap.get(cId);
    circuitsSummary.push({
      circuitId: cId,
      shortName: circuit?.shortName || circuit?.short_name || list[0]?.shortName || 'Etapa',
      circuitName: circuit?.name || list[0]?.circuitName || 'Circuito',
      grandPrix: circuit?.grandPrix || circuit?.grand_prix || list[0]?.grandPrix || 'Etapa',
      country: circuit?.country || list[0]?.country || '',
      flag: circuit?.flag || list[0]?.flag || '🏁',
      stats: {
        ...summarizeEntries(list),
        fastestLapRecords: buildFastestLapRecords(list),
        personalBestLapRecords: buildPersonalBestLapRecords(list)
      },
      history: list
    });
  }

  let selectedCircuitStats = null;
  if (circuitId) {
    const circuit = circuitsMap.get(circuitId) || null;
    const filteredEntries = chronologicalHistory.filter((item) => item.circuitId === circuitId);
    selectedCircuitStats = {
      circuitId,
      shortName: circuit?.shortName || circuit?.short_name || circuit?.grandPrix || circuit?.name || 'Circuito selecionado',
      circuitName: circuit?.name || 'Circuito selecionado',
      grandPrix: circuit?.grandPrix || circuit?.grand_prix || circuit?.name || 'Circuito',
      country: circuit?.country || '',
      flag: circuit?.flag || '🏁',
      stats: {
        ...summarizeEntries(filteredEntries),
        fastestLapRecords: buildFastestLapRecords(filteredEntries),
        personalBestLapRecords: buildPersonalBestLapRecords(filteredEntries)
      },
      history: filteredEntries
    };
  }

  return {
    participant: {
      id: participant.id,
      name: participant.name,
      photoName: participant.photoName || participant.photo_name || participant.name,
      status: participant.status || 'ACTIVE'
    },
    driver,
    overall,
    fastestLapRecords: overall.fastestLapRecords,
    personalBestLapRecords: overall.personalBestLapRecords,
    chronologicalHistory,
    evolutionSeries: chronologicalHistory.map((item) => ({
      roundNumber: item.roundNumber,
      label: `E${item.roundNumber}`,
      grandPrix: item.grandPrix,
      flag: item.flag,
      finishPosition: item.status === 'FINISHED' ? item.finishPosition : null,
      qualifyingPosition: item.qualifyingPosition,
      status: item.status,
      pointsEarned: item.totalPoints,
      cumulativePoints: item.cumulativePoints
    })),
    circuitsSummary,
    selectedCircuit: selectedCircuitStats
  };
}
