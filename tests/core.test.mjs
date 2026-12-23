import test from 'node:test';
import assert from 'node:assert/strict';

import { TEAMS_2025, DRIVERS_2025 } from '../shared/grid-2025.mjs';
import {
  calculateDriverRacePoints,
  computeChampionshipStandings,
  computeParticipantStatistics
} from '../shared/scoring.mjs';
import { mergeVisionExtractions } from '../shared/vision-contract.mjs';

test('Grid 2025 possui 10 equipes, 20 pilotos, Franco Colapinto na Alpine e sem Jack Doohan', () => {
  assert.equal(TEAMS_2025.length, 10);
  assert.equal(DRIVERS_2025.length, 20);
  const colapinto = DRIVERS_2025.find((d) => d.id === 'franco-colapinto');
  assert.ok(colapinto);
  assert.equal(colapinto.teamId, 'alpine');
  assert.equal(DRIVERS_2025.some((d) => d.name.toLowerCase().includes('doohan')), false);
});

test('Sistema de pontuação, status e volta mais rápida seguem regras oficiais', () => {
  assert.deepEqual(
    calculateDriverRacePoints({ finishPosition: 1, status: 'FINISHED', fastestLap: true }).totalPoints,
    26
  );
  assert.deepEqual(
    calculateDriverRacePoints({ finishPosition: 4, status: 'FINISHED', fastestLap: true }).totalPoints,
    13
  );
  assert.deepEqual(
    calculateDriverRacePoints({ finishPosition: 10, status: 'FINISHED', fastestLap: true }).totalPoints,
    2
  );

  // 11º com volta mais rápida = 0 pontos extras, mas mantém registro estatístico
  const p11 = calculateDriverRacePoints({ finishPosition: 11, status: 'FINISHED', fastestLap: true });
  assert.equal(p11.totalPoints, 0);
  assert.equal(p11.fastestLap, true);

  // DNF com volta mais rápida = 0 pontos, mantém registro estatístico
  const dnf = calculateDriverRacePoints({ finishPosition: 18, status: 'DNF', fastestLap: true });
  assert.equal(dnf.totalPoints, 0);
  assert.equal(dnf.fastestLap, true);

  // DSQ com volta mais rápida = 0 pontos e invalida registro estatístico da volta mais rápida
  const dsq = calculateDriverRacePoints({ finishPosition: 20, status: 'DSQ', fastestLap: true });
  assert.equal(dsq.totalPoints, 0);
  assert.equal(dsq.fastestLap, false);
});

test('Desempate oficial FIA (pontos -> vitórias -> 2ºs lugares) e estatísticas individuais sem distorção de DNF', () => {
  const participants = [
    { id: 'p-bor', name: 'Lucas', driverId: 'gabriel-bortoleto', status: 'ACTIVE' }
  ];
  const rounds = [
    { id: 'r1', circuitId: 'brazil-interlagos', roundNumber: 1, sortOrder: 1 },
    { id: 'r2', circuitId: 'italy-monza', roundNumber: 2, sortOrder: 2 }
  ];
  const raceResults = [
    { id: 'res1', roundId: 'r1', processingStatus: 'CONFIRMED' },
    { id: 'res2', roundId: 'r2', processingStatus: 'CONFIRMED' }
  ];
  // Piastri: 1º (25) + 11º (0) = 25 pts (1 vitória)
  // Norris: 2º (18) + 6º + VR (9) -> ajustemos para 2º (18) + 7º + VR (7) = 25 pts (0 vitórias)
  const racePositions = [
    { raceResultId: 'res1', driverId: 'oscar-piastri', qualifyingPosition: 1, finishPosition: 1, status: 'FINISHED', fastestLap: false },
    { raceResultId: 'res1', driverId: 'lando-norris', qualifyingPosition: 2, finishPosition: 2, status: 'FINISHED', fastestLap: false },
    { raceResultId: 'res1', driverId: 'gabriel-bortoleto', qualifyingPosition: 1, finishPosition: 3, status: 'FINISHED', fastestLap: false },

    { raceResultId: 'res2', driverId: 'oscar-piastri', qualifyingPosition: 5, finishPosition: 11, status: 'FINISHED', fastestLap: false },
    { raceResultId: 'res2', driverId: 'lando-norris', qualifyingPosition: 3, finishPosition: 7, status: 'FINISHED', fastestLap: true },
    { raceResultId: 'res2', driverId: 'gabriel-bortoleto', qualifyingPosition: 4, finishPosition: 19, status: 'DNF', fastestLap: true }
  ];

  const standings = computeChampionshipStandings({ participants, raceResults, racePositions });
  assert.equal(standings[0].driverId, 'oscar-piastri');
  assert.equal(standings[1].driverId, 'lando-norris');
  assert.equal(standings[0].totalPoints, 25);
  assert.equal(standings[1].totalPoints, 25);

  // Piloto IA não gera perfil individual
  assert.equal(
    computeParticipantStatistics({ driverId: 'oscar-piastri', participants, rounds, raceResults, racePositions }),
    null
  );

  // Participante humano: média considera apenas FINISHED (P3 -> média 3, não distorcida pelo DNF em P19)
  const borStats = computeParticipantStatistics({
    participantId: 'p-bor',
    participants,
    rounds,
    raceResults,
    racePositions
  });
  assert.ok(borStats);
  assert.equal(borStats.overall.racesDisputed, 2);
  assert.equal(borStats.overall.racesFinished, 1);
  assert.equal(borStats.overall.averageFinishPosition, 3);
  assert.equal(borStats.overall.dnfDsqCount, 1);
  assert.equal(borStats.overall.fastestLaps, 1);
});

test('Deduplicação de 2 imagens elimina sobreposição do 5º colocado (Hamilton)', () => {
  const img1 = {
    rows: [
      { position: 1, driverName: 'Piastri' },
      { position: 2, driverName: 'Norris' },
      { position: 3, driverName: 'Verstappen' },
      { position: 4, driverName: 'Leclerc' },
      { position: 5, driverName: 'Hamilton' }
    ]
  };
  const img2 = {
    rows: [
      { position: 5, driverName: 'Hamilton' },
      { position: 6, driverName: 'Russell' },
      { position: 7, driverName: 'Antonelli' },
      { position: 8, driverName: 'Alonso' },
      { position: 9, driverName: 'Sainz' }
    ]
  };

  const merged = mergeVisionExtractions([img1, img2]);
  assert.equal(merged.issues.length, 0);
  assert.equal(merged.rows.length, 9);
  const hamiltonRows = merged.rows.filter((r) => r.driverId === 'lewis-hamilton');
  assert.equal(hamiltonRows.length, 1);
  assert.equal(hamiltonRows[0].position, 5);
});
