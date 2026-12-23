// Conjunto de dados ESTRITAMENTE DEMONSTRATIVO e somente leitura.
// Mantido em módulo separado para nunca se misturar aos dados oficiais do banco SQLite.

import { TEAMS_2025, DRIVERS_2025, enrichDriverWithTeam } from '../../shared/grid-2025.mjs';
import { CIRCUITS_CATALOG, CIRCUITS_BY_ID } from '../../shared/circuits.mjs';
import {
  DEFAULT_SCORING_CONFIG,
  calculateDriverRacePoints,
  computeChampionshipStandings,
  computeParticipantStatistics
} from '../../shared/scoring.mjs';

const DEMO_CHAMP_ID = 'demo-f125-preview';

const DEMO_PARTICIPANTS_RAW = [
  { id: 'demo-p1', name: 'Lucas', driverId: 'gabriel-bortoleto', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' },
  { id: 'demo-p2', name: 'Matheus', driverId: 'lewis-hamilton', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' },
  { id: 'demo-p3', name: 'Rafael', driverId: 'oscar-piastri', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' },
  { id: 'demo-p4', name: 'Bruno', driverId: 'max-verstappen', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' },
  { id: 'demo-p5', name: 'Thiago', driverId: 'charles-leclerc', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' },
  { id: 'demo-p6', name: 'Diego', driverId: 'franco-colapinto', championshipId: DEMO_CHAMP_ID, status: 'ACTIVE' }
];

const DEMO_ROUNDS_RAW = [
  { id: 'demo-r1', championshipId: DEMO_CHAMP_ID, circuitId: 'australia-melbourne', roundNumber: 1, sortOrder: 1, status: 'COMPLETED', raceDate: '2025-03-16' },
  { id: 'demo-r2', championshipId: DEMO_CHAMP_ID, circuitId: 'japan-suzuka', roundNumber: 2, sortOrder: 2, status: 'COMPLETED', raceDate: '2025-04-06' },
  { id: 'demo-r3', championshipId: DEMO_CHAMP_ID, circuitId: 'brazil-interlagos', roundNumber: 3, sortOrder: 3, status: 'COMPLETED', raceDate: '2025-05-04' },
  { id: 'demo-r4', championshipId: DEMO_CHAMP_ID, circuitId: 'monaco-monte-carlo', roundNumber: 4, sortOrder: 4, status: 'NEXT', raceDate: '2025-05-25' },
  { id: 'demo-r5', championshipId: DEMO_CHAMP_ID, circuitId: 'belgium-spa', roundNumber: 5, sortOrder: 5, status: 'UPCOMING', raceDate: '2025-06-15' },
  { id: 'demo-r6', championshipId: DEMO_CHAMP_ID, circuitId: 'italy-monza', roundNumber: 6, sortOrder: 6, status: 'UPCOMING', raceDate: '2025-07-06' }
];

function buildRaceGrid(orderDriverIds, qualifyingOrderIds, { fastestLapDriverId, dnfIds = [], dsqIds = [] } = {}) {
  const qualMap = new Map(qualifyingOrderIds.map((id, idx) => [id, idx + 1]));
  return orderDriverIds.map((driverId, idx) => {
    let status = 'FINISHED';
    if (dnfIds.includes(driverId)) status = 'DNF';
    if (dsqIds.includes(driverId)) status = 'DSQ';
    const computed = calculateDriverRacePoints({
      qualifyingPosition: qualMap.get(driverId) || idx + 1,
      finishPosition: idx + 1,
      status,
      fastestLap: driverId === fastestLapDriverId
    });
    return {
      driverId,
      ...computed
    };
  });
}

export function buildIsolatedDemoState() {
  const teams = TEAMS_2025.map((t) => ({
    id: t.id,
    name: t.name,
    primaryColor: t.primaryColor,
    secondaryColors: [...t.secondaryColors]
  }));
  const teamsMap = Object.fromEntries(teams.map((t) => [t.id, t]));
  const drivers = DRIVERS_2025.map((d) => enrichDriverWithTeam(d, teamsMap));
  const driversMap = Object.fromEntries(drivers.map((d) => [d.id, d]));

  const participants = DEMO_PARTICIPANTS_RAW.map((p) => ({
    ...p,
    driver: driversMap[p.driverId] || null
  }));
  const participantsByDriver = Object.fromEntries(participants.map((p) => [p.driverId, p]));

  // Etapa 1: Melbourne (Bortoleto vence com volta mais rápida = 26 pts)
  const r1Order = [
    'gabriel-bortoleto', 'oscar-piastri', 'lewis-hamilton', 'max-verstappen', 'charles-leclerc',
    'lando-norris', 'george-russell', 'franco-colapinto', 'carlos-sainz', 'kimi-antonelli',
    'fernando-alonso', 'pierre-gasly', 'alexander-albon', 'yuki-tsunoda', 'nico-hulkenberg',
    'esteban-ocon', 'isack-hadjar', 'oliver-bearman', 'liam-lawson', 'lance-stroll'
  ];
  const r1Qual = [
    'oscar-piastri', 'gabriel-bortoleto', 'max-verstappen', 'lewis-hamilton', 'charles-leclerc',
    'lando-norris', 'george-russell', 'carlos-sainz', 'franco-colapinto', 'kimi-antonelli',
    'fernando-alonso', 'alexander-albon', 'pierre-gasly', 'yuki-tsunoda', 'nico-hulkenberg',
    'esteban-ocon', 'oliver-bearman', 'isack-hadjar', 'liam-lawson', 'lance-stroll'
  ];

  // Etapa 2: Suzuka (Piastri vence; Hamilton faz volta mais rápida em 2º; Bortoleto 3º; Verstappen DNF)
  const r2Order = [
    'oscar-piastri', 'lewis-hamilton', 'gabriel-bortoleto', 'charles-leclerc', 'lando-norris',
    'george-russell', 'franco-colapinto', 'yuki-tsunoda', 'kimi-antonelli', 'fernando-alonso',
    'carlos-sainz', 'pierre-gasly', 'nico-hulkenberg', 'alexander-albon', 'esteban-ocon',
    'oliver-bearman', 'isack-hadjar', 'liam-lawson', 'lance-stroll', 'max-verstappen'
  ];
  const r2Qual = [
    'max-verstappen', 'oscar-piastri', 'lewis-hamilton', 'gabriel-bortoleto', 'charles-leclerc',
    'lando-norris', 'yuki-tsunoda', 'george-russell', 'franco-colapinto', 'kimi-antonelli',
    'carlos-sainz', 'fernando-alonso', 'pierre-gasly', 'alexander-albon', 'nico-hulkenberg',
    'esteban-ocon', 'isack-hadjar', 'oliver-bearman', 'liam-lawson', 'lance-stroll'
  ];

  // Etapa 3: Interlagos (Hamilton vence; Verstappen 2º; Bortoleto 4º; Colapinto P11 com volta mais rápida -> 0 pt extra, mas conta na estatística!)
  const r3Order = [
    'lewis-hamilton', 'max-verstappen', 'charles-leclerc', 'gabriel-bortoleto', 'oscar-piastri',
    'lando-norris', 'george-russell', 'carlos-sainz', 'kimi-antonelli', 'nico-hulkenberg',
    'franco-colapinto', 'fernando-alonso', 'pierre-gasly', 'alexander-albon', 'yuki-tsunoda',
    'esteban-ocon', 'oliver-bearman', 'isack-hadjar', 'lance-stroll', 'liam-lawson'
  ];
  const r3Qual = [
    'gabriel-bortoleto', 'lewis-hamilton', 'max-verstappen', 'charles-leclerc', 'oscar-piastri',
    'lando-norris', 'george-russell', 'franco-colapinto', 'carlos-sainz', 'kimi-antonelli',
    'nico-hulkenberg', 'fernando-alonso', 'pierre-gasly', 'alexander-albon', 'yuki-tsunoda',
    'oliver-bearman', 'esteban-ocon', 'isack-hadjar', 'liam-lawson', 'lance-stroll'
  ];

  const demoGrids = [
    {
      resultId: 'demo-res-1',
      roundId: 'demo-r1',
      date: '2025-03-16',
      rows: buildRaceGrid(r1Order, r1Qual, { fastestLapDriverId: 'gabriel-bortoleto', dnfIds: ['lance-stroll'] })
    },
    {
      resultId: 'demo-res-2',
      roundId: 'demo-r2',
      date: '2025-04-06',
      rows: buildRaceGrid(r2Order, r2Qual, { fastestLapDriverId: 'lewis-hamilton', dnfIds: ['max-verstappen'] })
    },
    {
      resultId: 'demo-res-3',
      roundId: 'demo-r3',
      date: '2025-05-04',
      rows: buildRaceGrid(r3Order, r3Qual, { fastestLapDriverId: 'franco-colapinto', dsqIds: ['liam-lawson'] })
    }
  ];

  const raceResults = [];
  const racePositions = [];
  const resultsByRound = new Map();

  for (const item of demoGrids) {
    raceResults.push({
      id: item.resultId,
      championshipId: DEMO_CHAMP_ID,
      roundId: item.roundId,
      date: item.date,
      processingStatus: 'CONFIRMED'
    });

    const enrichedPositions = item.rows.map((row, index) => {
      const driver = driversMap[row.driverId];
      const participant = participantsByDriver[row.driverId] || null;
      const posObj = {
        id: `${item.resultId}-p${index + 1}`,
        raceResultId: item.resultId,
        driverId: row.driverId,
        driverName: driver.name,
        driverCode: driver.code,
        flag: driver.flag,
        teamId: driver.teamId,
        teamName: driver.teamName,
        teamColor: driver.teamColor,
        isParticipant: Boolean(participant),
        participantName: participant?.name || null,
        qualifyingPosition: row.qualifyingPosition,
        finishPosition: row.finishPosition,
        status: row.status,
        basePoints: row.basePoints,
        fastestLap: row.fastestLap,
        fastestLapPoints: row.fastestLapPoints,
        totalPoints: row.totalPoints
      };
      racePositions.push(posObj);
      return posObj;
    });

    resultsByRound.set(item.roundId, {
      id: item.resultId,
      championshipId: DEMO_CHAMP_ID,
      roundId: item.roundId,
      date: item.date,
      processingStatus: 'CONFIRMED',
      poleDriver: enrichedPositions.find((p) => p.qualifyingPosition === 1) || null,
      winnerDriver: enrichedPositions.find((p) => p.finishPosition === 1 && p.status === 'FINISHED') || null,
      fastestLapDriver: enrichedPositions.find((p) => p.fastestLap && p.status !== 'DSQ') || null,
      positions: enrichedPositions
    });
  }

  const circuits = CIRCUITS_CATALOG.map((c) => ({ ...c }));
  const rounds = DEMO_ROUNDS_RAW.map((r) => ({
    ...r,
    circuit: CIRCUITS_BY_ID[r.circuitId] || null,
    result: resultsByRound.get(r.id) || null
  }));

  const standings = computeChampionshipStandings({
    drivers,
    teams,
    participants,
    raceResults,
    racePositions
  });

  const participantProfiles = participants
    .map((p) =>
      computeParticipantStatistics({
        participantId: p.id,
        drivers,
        teams,
        participants,
        circuits,
        rounds,
        raceResults,
        racePositions
      })
    )
    .filter(Boolean);

  const demoChamp = {
    id: DEMO_CHAMP_ID,
    name: 'Copa F1 25 (Demonstração)',
    season: 2025,
    status: 'ACTIVE',
    scoringConfig: DEFAULT_SCORING_CONFIG,
    createdAt: '2025-03-01T00:00:00.000Z'
  };

  return {
    v: 1,
    source: 'ISOLATED_DEMO_DATASET',
    isDemo: true,
    version: 1,
    serverNow: Date.now(),
    connectedClients: 0,
    championships: [demoChamp],
    activeChampionship: demoChamp,
    teams,
    drivers,
    circuits,
    participants,
    rounds,
    standings,
    participantProfiles
  };
}
