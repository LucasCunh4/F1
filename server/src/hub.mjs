import { DurableObject } from 'cloudflare:workers';
import {
  PROTOCOL_VERSION,
  AppError,
  requireValue,
  isPlainObject,
  validateRequestId,
  sanitizeText,
  normalizeChampionshipCode,
  parseWsEnvelope,
  formatError
} from './protocol.mjs';
import { initializeDatabase, DEFAULT_CHAMPIONSHIP_ID } from './schema.mjs';
import {
  GRID_SIZE,
  RACE_STATUSES,
  DEFAULT_SCORING_CONFIG,
  calculateDriverRacePoints,
  computeChampionshipStandings,
  computeConstructorStandings,
  computeParticipantStatistics
} from '../../shared/scoring.mjs';
import { enrichDriverWithTeam } from '../../shared/grid-2025.mjs';
import { CIRCUITS_BY_ID } from '../../shared/circuits.mjs';
import {
  validateVisionUploadDescriptor,
  VISION_PIPELINE_STEPS
} from '../../shared/vision-contract.mjs';

function resolveChampionshipScoringConfig(rawScoringConfig, fastestLapCol) {
  let parsed = {};
  if (typeof rawScoringConfig === 'string' && rawScoringConfig.trim()) {
    try {
      parsed = JSON.parse(rawScoringConfig);
    } catch {
      parsed = {};
    }
  } else if (rawScoringConfig && typeof rawScoringConfig === 'object') {
    parsed = rawScoringConfig;
  }

  let fastestLapPointEnabled = true;
  if (fastestLapCol === 0 || fastestLapCol === false) {
    fastestLapPointEnabled = false;
  } else if (fastestLapCol === 1 || fastestLapCol === true) {
    fastestLapPointEnabled = parsed.fastestLapPointEnabled !== false;
  } else if (parsed.fastestLapPointEnabled === false) {
    fastestLapPointEnabled = false;
  }

  return {
    ...DEFAULT_SCORING_CONFIG,
    ...parsed,
    fastestLapPointEnabled,
    fastestLapBonus: fastestLapPointEnabled ? 1 : 0
  };
}

export class ChampionshipHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      initializeDatabase(this.sql, (fn) => this.ctx.storage.transactionSync(fn));
    });
  }

  getMeta(key) {
    const row = this.sql.exec('SELECT value FROM HubMeta WHERE key = ?', key).toArray()[0];
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.sql.exec(
      'INSERT INTO HubMeta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      String(value)
    );
  }

  getVersion() {
    const val = this.getMeta('version');
    return val ? Number(val) : 1;
  }

  bumpVersion() {
    const next = this.getVersion() + 1;
    this.setMeta('version', String(next));
    return next;
  }

  isInitialized() {
    if (this.getMeta('initialized') === '0') return false;
    const champ = this.sql.exec('SELECT id FROM Championships LIMIT 1').toArray()[0];
    return Boolean(champ);
  }

  getChampionshipCode() {
    const metaCode = this.getMeta('championship_code');
    if (metaCode) return metaCode;
    const row = this.sql.exec('SELECT code FROM Championships LIMIT 1').toArray()[0];
    return row?.code || null;
  }

  getActiveChampionshipId() {
    const saved = this.getMeta('active_championship_id');
    if (saved) {
      const exists = this.sql.exec('SELECT id FROM Championships WHERE id = ?', saved).toArray()[0];
      if (exists) return saved;
    }
    const fallback = this.sql.exec('SELECT id FROM Championships ORDER BY created_at DESC LIMIT 1').toArray()[0];
    return fallback?.id || DEFAULT_CHAMPIONSHIP_ID;
  }

  recomputeCalendarStatuses(championshipId) {
    const rounds = this.sql.exec(
      `SELECT r.id, r.sort_order, r.round_number, res.processing_status
       FROM ChampionshipRounds r
       LEFT JOIN RaceResults res ON res.round_id = r.id
       WHERE r.championship_id = ?
       ORDER BY r.sort_order ASC, r.round_number ASC`,
      championshipId
    ).toArray();

    let nextAssigned = false;
    rounds.forEach((round, index) => {
      const number = index + 1;
      let status = 'UPCOMING';
      if (round.processing_status === 'CONFIRMED') {
        status = 'COMPLETED';
      } else if (!nextAssigned) {
        status = 'NEXT';
        nextAssigned = true;
      }
      this.sql.exec(
        `UPDATE ChampionshipRounds
         SET round_number = ?, sort_order = ?, status = ?
         WHERE id = ?`,
        number,
        number,
        status,
        round.id
      );
    });
  }

  initializeNewChampionship({
    code,
    name = 'Campeonato F1 25',
    season = 2025,
    circuitIds = [],
    creator = null,
    fastestLapPointEnabled = true
  }) {
    const safeCode = normalizeChampionshipCode(code);
    if (this.isInitialized()) {
      return { collision: true };
    }

    const safeName = sanitizeText(String(name || 'Campeonato F1 25'), 64);
    const safeSeason = Number(season || 2025);
    requireValue(Number.isInteger(safeSeason) && safeSeason >= 2020 && safeSeason <= 2035, 'BAD_PAYLOAD', 400, 'Temporada inválida.');
    requireValue(Array.isArray(circuitIds) && circuitIds.length >= 1 && circuitIds.length <= 40, 'BAD_PAYLOAD', 400, 'Selecione pelo menos 1 pista para o calendário.');

    const flEnabled = fastestLapPointEnabled !== false;
    const scoringConfig = {
      ...DEFAULT_SCORING_CONFIG,
      fastestLapPointEnabled: flEnabled,
      fastestLapBonus: flEnabled ? 1 : 0
    };

    const validCircuitIds = new Set(
      this.sql.exec('SELECT id FROM Circuits').toArray().map((c) => c.id)
    );
    const cleanedCircuitIds = circuitIds.map((rawId) => {
      const cId = sanitizeText(String(rawId), 64);
      requireValue(validCircuitIds.has(cId), 'NOT_FOUND', 404, `Circuito inválido: ${cId}`);
      return cId;
    });

    let creatorSpec = null;
    if (creator !== null && creator !== undefined) {
      requireValue(isPlainObject(creator), 'BAD_PAYLOAD');
      const driverId = sanitizeText(String(creator.driverId || ''), 64);
      const driver = this.sql.exec('SELECT id, available FROM Drivers WHERE id = ?', driverId).toArray()[0];
      requireValue(driver, 'NOT_FOUND', 404, 'Piloto não encontrado no grid 2025.');
      requireValue(driver.available === 1, 'DRIVER_UNAVAILABLE', 409);
      const photoName = sanitizeText(String(creator.photoName || creator.name || ''), 40);
      creatorSpec = { driverId, photoName };
    }

    let creatorParticipantId = null;
    this.ctx.storage.transactionSync(() => {
      const nowIso = new Date().toISOString();
      const champId = `champ-${safeCode.toLowerCase()}`;

      this.sql.exec('DELETE FROM Championships');
      this.sql.exec('DELETE FROM ProcessedRequests');
      this.sql.exec('DELETE FROM RoundSubmissionLocks');

      this.sql.exec(
        `INSERT INTO Championships (id, code, name, season, status, fastest_lap_point_enabled, scoring_config, created_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        champId,
        safeCode,
        safeName,
        safeSeason,
        flEnabled ? 1 : 0,
        JSON.stringify(scoringConfig),
        nowIso
      );

      cleanedCircuitIds.forEach((circuitId, idx) => {
        const order = idx + 1;
        this.sql.exec(
          `INSERT INTO ChampionshipRounds (id, championship_id, circuit_id, round_number, sort_order, status, race_date)
           VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          `rnd-${crypto.randomUUID().slice(0, 12)}`,
          champId,
          circuitId,
          order,
          order,
          order === 1 ? 'NEXT' : 'UPCOMING'
        );
      });

      if (creatorSpec) {
        creatorParticipantId = `part-${crypto.randomUUID().slice(0, 12)}`;
        this.sql.exec(
          `INSERT INTO Participants (id, name, photo_name, driver_id, championship_id, status)
           VALUES (?, ?, ?, ?, ?, 'ACTIVE')`,
          creatorParticipantId,
          creatorSpec.photoName,
          creatorSpec.photoName,
          creatorSpec.driverId,
          champId
        );
      }

      this.setMeta('initialized', '1');
      this.setMeta('championship_code', safeCode);
      this.setMeta('active_championship_id', champId);
      this.setMeta('version', '1');
    });

    return {
      collision: false,
      code: safeCode,
      creatorParticipantId,
      state: this.buildSnapshot()
    };
  }

  buildSnapshot(requestedChampionshipId = null) {
    requireValue(this.isInitialized(), 'CHAMPIONSHIP_NOT_FOUND', 404);

    const activeId = requestedChampionshipId || this.getActiveChampionshipId();
    const code = this.getChampionshipCode();

    const championships = this.sql.exec(
      `SELECT id, code, name, season, status, fastest_lap_point_enabled, scoring_config, created_at
       FROM Championships
       ORDER BY created_at DESC`
    ).toArray().map((row) => {
      const scoringConfig = resolveChampionshipScoringConfig(row.scoring_config, row.fastest_lap_point_enabled);
      return {
        id: row.id,
        code: row.code || code,
        name: row.name,
        season: row.season,
        status: row.status,
        fastestLapPointEnabled: scoringConfig.fastestLapPointEnabled,
        scoringConfig,
        createdAt: row.created_at
      };
    });

    const activeChampionship =
      championships.find((c) => c.id === activeId) || championships[0] || null;
    const champId = activeChampionship?.id || DEFAULT_CHAMPIONSHIP_ID;
    const activeScoringConfig = activeChampionship?.scoringConfig || DEFAULT_SCORING_CONFIG;

    const teams = this.sql.exec('SELECT id, name, primary_color, secondary_colors FROM Teams').toArray().map((t) => ({
      id: t.id,
      name: t.name,
      primaryColor: t.primary_color,
      secondaryColors: JSON.parse(t.secondary_colors)
    }));
    const teamsMap = Object.fromEntries(teams.map((t) => [t.id, t]));

    const drivers = this.sql.exec(
      'SELECT id, code, car_number, name, nationality, flag, team_id, available FROM Drivers'
    ).toArray().map((d) => enrichDriverWithTeam(d, teamsMap));
    const driversMap = Object.fromEntries(drivers.map((d) => [d.id, d]));

    const circuits = this.sql.exec(
      'SELECT id, slug, short_name, name, grand_prix, country, flag, is_inverted FROM Circuits'
    ).toArray().map((c) => ({
      id: c.id,
      slug: c.slug,
      shortName: c.short_name || c.grand_prix,
      name: c.name,
      grandPrix: c.grand_prix,
      country: c.country,
      flag: c.flag,
      isInverted: Boolean(c.is_inverted)
    }));
    const circuitsMap = Object.fromEntries(circuits.map((c) => [c.id, c]));

    const participants = this.sql.exec(
      `SELECT id, name, photo_name, driver_id, championship_id, status
       FROM Participants
       WHERE championship_id = ? AND status = 'ACTIVE'
       ORDER BY name ASC`,
      champId
    ).toArray().map((p) => {
      const photoName = p.photo_name || p.name;
      return {
        id: p.id,
        name: photoName,
        photoName,
        driverId: p.driver_id,
        championshipId: p.championship_id,
        status: p.status,
        driver: driversMap[p.driver_id] || null
      };
    });
    const participantsByDriver = Object.fromEntries(participants.map((p) => [p.driverId, p]));

    const rawRounds = this.sql.exec(
      `SELECT id, championship_id, circuit_id, round_number, sort_order, status, race_date
       FROM ChampionshipRounds
       WHERE championship_id = ?
       ORDER BY sort_order ASC, round_number ASC`,
      champId
    ).toArray();

    const rawResults = this.sql.exec(
      `SELECT id, championship_id, round_id, date, processing_status, submitted_by
       FROM RaceResults
       WHERE championship_id = ?`,
      champId
    ).toArray();

    const rawPositions = rawResults.length > 0
      ? this.sql.exec(
          `SELECT p.id, p.race_result_id, p.driver_id, p.qualifying_position, p.finish_position,
                  p.status, p.base_points, p.fastest_lap, p.fastest_lap_time, p.best_lap_time,
                  p.fastest_lap_points, p.total_points
           FROM RacePositions p
           INNER JOIN RaceResults r ON r.id = p.race_result_id
           WHERE r.championship_id = ?
           ORDER BY p.finish_position ASC`,
          champId
        ).toArray()
      : [];

    const positionsByResult = new Map();
    for (const pos of rawPositions) {
      if (!positionsByResult.has(pos.race_result_id)) {
        positionsByResult.set(pos.race_result_id, []);
      }
      const driver = driversMap[pos.driver_id] || null;
      const participant = participantsByDriver[pos.driver_id] || null;
      const displayName = participant?.photoName || participant?.name || driver?.name || pos.driver_id;
      const humanBestLapTime = participant
        ? (pos.best_lap_time || (pos.fastest_lap ? (pos.fastest_lap_time || null) : null))
        : null;
      positionsByResult.get(pos.race_result_id).push({
        id: pos.id,
        raceResultId: pos.race_result_id,
        driverId: pos.driver_id,
        driverName: driver?.name || pos.driver_id,
        displayName,
        driverCode: driver?.code || '',
        flag: participant ? '🇧🇷' : (driver?.flag || '🏁'),
        teamId: driver?.teamId || '',
        teamName: driver?.teamName || '',
        teamColor: driver?.teamColor || '#888888',
        isParticipant: Boolean(participant),
        participantName: participant?.photoName || participant?.name || null,
        qualifyingPosition: pos.qualifying_position,
        finishPosition: pos.finish_position,
        status: pos.status,
        basePoints: pos.base_points,
        fastestLap: Boolean(pos.fastest_lap),
        fastestLapTime: pos.fastest_lap ? (pos.fastest_lap_time || humanBestLapTime || null) : null,
        bestLapTime: humanBestLapTime,
        fastestLapPoints: pos.fastest_lap_points,
        totalPoints: pos.total_points
      });
    }

    const resultsByRound = new Map();
    for (const res of rawResults) {
      const positions = positionsByResult.get(res.id) || [];
      const poleEntry = positions.find((p) => p.qualifyingPosition === 1) || null;
      const podium =
        res.processing_status === 'CONFIRMED'
          ? positions
              .filter((p) => p.status === 'FINISHED' && p.finishPosition >= 1 && p.finishPosition <= 3)
              .sort((a, b) => a.finishPosition - b.finishPosition)
          : [];
      const winnerEntry = podium.find((p) => p.finishPosition === 1) || null;
      const fastestLapEntry =
        res.processing_status === 'CONFIRMED'
          ? positions.find((p) => p.fastestLap && p.status !== 'DSQ') || null
          : null;

      resultsByRound.set(res.round_id, {
        id: res.id,
        championshipId: res.championship_id,
        roundId: res.round_id,
        date: res.date,
        processingStatus: res.processing_status,
        submittedBy: res.submitted_by || null,
        poleDriver: poleEntry,
        winnerDriver: winnerEntry,
        fastestLapDriver: fastestLapEntry,
        podium,
        positions
      });
    }

    const rounds = rawRounds.map((r) => {
      const circuit = circuitsMap[r.circuit_id] || null;
      const result = resultsByRound.get(r.id) || null;
      return {
        id: r.id,
        championshipId: r.championship_id,
        circuitId: r.circuit_id,
        roundNumber: r.round_number,
        sortOrder: r.sort_order,
        status: r.status,
        raceDate: r.race_date,
        circuit,
        result
      };
    });

    const confirmedResults = rawResults
      .filter((r) => r.processing_status === 'CONFIRMED')
      .map((r) => ({
        id: r.id,
        championshipId: r.championship_id,
        roundId: r.round_id,
        date: r.date,
        processingStatus: r.processing_status
      }));

    const confirmedResultIds = new Set(confirmedResults.map((r) => r.id));
    const confirmedPositions = rawPositions
      .filter((p) => confirmedResultIds.has(p.race_result_id))
      .map((p) => {
        const isHuman = Boolean(participantsByDriver[p.driver_id]);
        const humanBestLapTime = isHuman
          ? (p.best_lap_time || (p.fastest_lap ? (p.fastest_lap_time || null) : null))
          : null;
        return {
          id: p.id,
          raceResultId: p.race_result_id,
          driverId: p.driver_id,
          qualifyingPosition: p.qualifying_position,
          finishPosition: p.finish_position,
          status: p.status,
          basePoints: p.base_points,
          fastestLap: Boolean(p.fastest_lap),
          fastestLapTime: p.fastest_lap ? (p.fastest_lap_time || humanBestLapTime || null) : null,
          bestLapTime: humanBestLapTime,
          fastestLapPoints: p.fastest_lap_points,
          totalPoints: p.total_points
        };
      });

    const standings = computeChampionshipStandings({
      drivers,
      teams,
      participants,
      raceResults: confirmedResults,
      racePositions: confirmedPositions,
      scoringConfig: activeScoringConfig
    });

    const constructorStandings = computeConstructorStandings({
      drivers,
      teams,
      participants,
      raceResults: confirmedResults,
      racePositions: confirmedPositions,
      scoringConfig: activeScoringConfig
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
          raceResults: confirmedResults,
          racePositions: confirmedPositions,
          scoringConfig: activeScoringConfig
        })
      )
      .filter(Boolean);

    const activeSockets = this.ctx.getWebSockets().filter((ws) => ws.readyState === 1).length;

    return {
      v: PROTOCOL_VERSION,
      source: 'OFFICIAL_BACKEND',
      code: activeChampionship?.code || code,
      version: this.getVersion(),
      serverNow: Date.now(),
      connectedClients: activeSockets,
      championships,
      activeChampionship,
      teams,
      drivers,
      circuits,
      participants,
      rounds,
      standings,
      constructorStandings,
      participantProfiles
    };
  }

  executeCommand({ id, type, data = {}, expectedVersion = null, actorName = null }) {
    validateRequestId(id);
    requireValue(isPlainObject(data), 'BAD_PAYLOAD');
    requireValue(this.isInitialized(), 'CHAMPIONSHIP_NOT_FOUND', 404);

    if (type === 'sync') {
      return {
        duplicate: false,
        changed: false,
        event: null,
        state: this.buildSnapshot(typeof data.championshipId === 'string' ? data.championshipId : null)
      };
    }

    const fingerprint = JSON.stringify([type, data]);
    const existingReq = this.sql
      .exec('SELECT fingerprint, version FROM ProcessedRequests WHERE request_id = ?', id)
      .toArray()[0];

    if (existingReq) {
      requireValue(existingReq.fingerprint === fingerprint, 'REQUEST_REUSED', 409);
      return {
        duplicate: true,
        changed: false,
        event: null,
        state: this.isInitialized() ? this.buildSnapshot() : null
      };
    }

    const currentVersion = this.getVersion();
    if (expectedVersion !== null && expectedVersion !== undefined) {
      requireValue(expectedVersion === currentVersion, 'STALE_STATE', 409);
    }

    let event = null;
    let extraResult = null;
    let deletedChampionship = false;

    this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.sql.exec('DELETE FROM RoundSubmissionLocks WHERE expires_at <= ?', now);

      switch (type) {
        case 'update-championship': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const found = this.sql.exec('SELECT id FROM Championships WHERE id = ?', champId).toArray()[0];
          requireValue(found, 'NOT_FOUND', 404, 'Campeonato não encontrado.');
          const name = sanitizeText(data.name, 64);
          const season = Number(data.season || 2025);
          const status = String(data.status || 'ACTIVE').toUpperCase();
          requireValue(['ACTIVE', 'PLANNED', 'FINISHED'].includes(status), 'BAD_PAYLOAD');
          requireValue(Number.isInteger(season) && season >= 2020 && season <= 2035, 'BAD_PAYLOAD');
          this.sql.exec(
            'UPDATE Championships SET name = ?, season = ?, status = ? WHERE id = ?',
            name,
            season,
            status,
            champId
          );
          event = { type: 'championship-updated', championshipId: champId, actorName };
          break;
        }

        case 'delete-championship': {
          this.sql.exec('DELETE FROM Championships');
          this.sql.exec('DELETE FROM RoundSubmissionLocks');
          this.setMeta('initialized', '0');
          deletedChampionship = true;
          event = { type: 'championship-deleted', actorName };
          break;
        }

        case 'upsert-participant': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const photoName = sanitizeText(String(data.photoName || data.name || ''), 40);
          const driverId = sanitizeText(data.driverId, 64);
          const driver = this.sql.exec('SELECT id, available FROM Drivers WHERE id = ?', driverId).toArray()[0];
          requireValue(driver, 'NOT_FOUND', 404, 'Piloto não encontrado no grid 2025.');
          requireValue(driver.available === 1, 'DRIVER_UNAVAILABLE', 409);

          const participantId = data.participantId
            ? sanitizeText(data.participantId, 64)
            : `part-${crypto.randomUUID().slice(0, 12)}`;

          const occupied = this.sql.exec(
            'SELECT id FROM Participants WHERE championship_id = ? AND driver_id = ? AND id != ?',
            champId,
            driverId,
            participantId
          ).toArray()[0];
          requireValue(!occupied, 'DUPLICATE_DRIVER_ASSIGNMENT', 409);

          const exists = this.sql.exec(
            'SELECT id FROM Participants WHERE id = ? AND championship_id = ?',
            participantId,
            champId
          ).toArray()[0];

          if (exists) {
            this.sql.exec(
              'UPDATE Participants SET name = ?, photo_name = ?, driver_id = ?, status = ? WHERE id = ?',
              photoName,
              photoName,
              driverId,
              'ACTIVE',
              participantId
            );
          } else {
            this.sql.exec(
              'INSERT INTO Participants (id, name, photo_name, driver_id, championship_id, status) VALUES (?, ?, ?, ?, ?, ?)',
              participantId,
              photoName,
              photoName,
              driverId,
              champId,
              'ACTIVE'
            );
          }
          extraResult = { participantId, driverId, photoName };
          event = { type: 'participant-upserted', participantId, driverId, photoName, actorName };
          break;
        }

        case 'remove-participant': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const participantId = sanitizeText(data.participantId, 64);
          this.sql.exec(
            'DELETE FROM Participants WHERE id = ? AND championship_id = ?',
            participantId,
            champId
          );
          event = { type: 'participant-removed', participantId, actorName };
          break;
        }

        case 'add-round': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const circuitId = sanitizeText(data.circuitId, 64);
          const circuit = this.sql.exec('SELECT id FROM Circuits WHERE id = ?', circuitId).toArray()[0];
          requireValue(circuit, 'NOT_FOUND', 404, 'Circuito não encontrado no catálogo.');
          const raceDate = data.raceDate ? sanitizeText(String(data.raceDate), 24, true) || null : null;

          const maxRow = this.sql.exec(
            'SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM ChampionshipRounds WHERE championship_id = ?',
            champId
          ).toArray()[0];
          const nextOrder = (maxRow?.max_order || 0) + 1;
          const roundId = `rnd-${crypto.randomUUID().slice(0, 12)}`;

          this.sql.exec(
            `INSERT INTO ChampionshipRounds (id, championship_id, circuit_id, round_number, sort_order, status, race_date)
             VALUES (?, ?, ?, ?, ?, 'UPCOMING', ?)`,
            roundId,
            champId,
            circuitId,
            nextOrder,
            nextOrder,
            raceDate
          );
          this.recomputeCalendarStatuses(champId);
          event = { type: 'round-added', roundId, circuitId, actorName };
          break;
        }

        case 'update-round': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const roundId = sanitizeText(data.roundId, 64);
          const round = this.sql.exec(
            'SELECT id, circuit_id, race_date FROM ChampionshipRounds WHERE id = ? AND championship_id = ?',
            roundId,
            champId
          ).toArray()[0];
          requireValue(round, 'NOT_FOUND', 404, 'Etapa não encontrada.');

          let circuitId = round.circuit_id;
          if (data.circuitId) {
            circuitId = sanitizeText(data.circuitId, 64);
            const circuit = this.sql.exec('SELECT id FROM Circuits WHERE id = ?', circuitId).toArray()[0];
            requireValue(circuit, 'NOT_FOUND', 404, 'Circuito inválido.');
          }
          const raceDate =
            data.raceDate !== undefined
              ? (data.raceDate ? sanitizeText(String(data.raceDate), 24, true) || null : null)
              : round.race_date;

          this.sql.exec(
            'UPDATE ChampionshipRounds SET circuit_id = ?, race_date = ? WHERE id = ?',
            circuitId,
            raceDate,
            roundId
          );
          event = { type: 'round-updated', roundId, actorName };
          break;
        }

        case 'reorder-rounds': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          requireValue(Array.isArray(data.orderedRoundIds) && data.orderedRoundIds.length > 0, 'BAD_PAYLOAD');
          const existingRounds = this.sql.exec(
            'SELECT id FROM ChampionshipRounds WHERE championship_id = ? ORDER BY sort_order ASC',
            champId
          ).toArray();
          requireValue(existingRounds.length === data.orderedRoundIds.length, 'BAD_PAYLOAD', 400, 'Lista de etapas divergente do calendário atual.');
          const existingIds = new Set(existingRounds.map((r) => r.id));
          const seen = new Set();
          for (const rId of data.orderedRoundIds) {
            requireValue(existingIds.has(rId) && !seen.has(rId), 'BAD_PAYLOAD');
            seen.add(rId);
          }

          data.orderedRoundIds.forEach((rId, idx) => {
            this.sql.exec(
              'UPDATE ChampionshipRounds SET sort_order = ?, round_number = ? WHERE id = ?',
              idx + 1,
              idx + 1,
              rId
            );
          });
          this.recomputeCalendarStatuses(champId);
          event = { type: 'rounds-reordered', actorName };
          break;
        }

        case 'remove-round': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const roundId = sanitizeText(data.roundId, 64);
          const hasResult = this.sql.exec(
            'SELECT id FROM RaceResults WHERE round_id = ? AND championship_id = ?',
            roundId,
            champId
          ).toArray()[0];
          if (hasResult && !data.force) {
            throw new AppError('ROUND_HAS_RESULTS', null, 409);
          }
          this.sql.exec('DELETE FROM ChampionshipRounds WHERE id = ? AND championship_id = ?', roundId, champId);
          this.recomputeCalendarStatuses(champId);
          event = { type: 'round-removed', roundId, actorName };
          break;
        }

        case 'save-round-result': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const roundId = sanitizeText(data.roundId, 64);
          const round = this.sql.exec(
            'SELECT id FROM ChampionshipRounds WHERE id = ? AND championship_id = ?',
            roundId,
            champId
          ).toArray()[0];
          requireValue(round, 'NOT_FOUND', 404, 'Etapa não encontrada neste campeonato.');

          const champRow = this.sql.exec(
            'SELECT scoring_config, fastest_lap_point_enabled FROM Championships WHERE id = ?',
            champId
          ).toArray()[0];
          const champScoringConfig = resolveChampionshipScoringConfig(
            champRow?.scoring_config,
            champRow?.fastest_lap_point_enabled
          );

          const activeLock = this.sql.exec(
            'SELECT locked_by FROM RoundSubmissionLocks WHERE round_id = ? AND expires_at > ?',
            roundId,
            now
          ).toArray()[0];
          requireValue(!activeLock || activeLock.locked_by === id, 'ROUND_LOCKED', 409);

          const sessionMode = String(data.sessionMode || 'FULL').toUpperCase();
          requireValue(['FULL', 'RACE', 'QUALIFYING_ONLY'].includes(sessionMode), 'BAD_PAYLOAD');
          const effectiveMode = sessionMode === 'QUALIFYING_ONLY' ? 'QUALIFYING_ONLY' : 'FULL';
          requireValue(Array.isArray(data.positions) && data.positions.length === GRID_SIZE, 'BAD_PAYLOAD', 400, `Informe os ${GRID_SIZE} pilotos do grid.`);

          const validDrivers = new Set(
            this.sql.exec('SELECT id FROM Drivers').toArray().map((d) => d.id)
          );
          const humanDriverIds = new Set(
            this.sql.exec(
              "SELECT driver_id FROM Participants WHERE championship_id = ? AND status = 'ACTIVE'",
              champId
            ).toArray().map((p) => p.driver_id)
          );

          const seenDrivers = new Set();
          const seenFinishPositions = new Set();
          const seenQualifyingPositions = new Set();
          let fastestLapCount = 0;

          const normalizedRows = data.positions.map((raw) => {
            requireValue(isPlainObject(raw), 'BAD_PAYLOAD');
            const driverId = sanitizeText(raw.driverId, 64);
            requireValue(validDrivers.has(driverId), 'BAD_PAYLOAD', 400, `Piloto inválido: ${driverId}`);
            requireValue(!seenDrivers.has(driverId), 'DUPLICATE_DRIVER_IN_RACE', 409);
            seenDrivers.add(driverId);

            if (effectiveMode === 'QUALIFYING_ONLY') {
              const qPos = Number(raw.qualifyingPosition ?? raw.finishPosition);
              requireValue(Number.isInteger(qPos) && qPos >= 1 && qPos <= GRID_SIZE, 'BAD_PAYLOAD', 400, 'Posição de classificação inválida.');
              requireValue(!seenQualifyingPositions.has(qPos), 'DUPLICATE_QUALIFYING_POSITION', 409);
              seenQualifyingPositions.add(qPos);
              return {
                driverId,
                qualifyingPosition: qPos,
                finishPosition: qPos,
                status: 'FINISHED',
                basePoints: 0,
                fastestLap: false,
                fastestLapTime: null,
                bestLapTime: null,
                fastestLapPoints: 0,
                totalPoints: 0
              };
            }

            const status = String(raw.status || 'FINISHED').toUpperCase();
            requireValue(RACE_STATUSES.includes(status), 'BAD_PAYLOAD');

            const isHuman = humanDriverIds.has(driverId);
            const requestedFastestLap = Boolean(raw.fastestLap);
            const requestedBestLapTime = isHuman
              ? (raw.bestLapTime ?? raw.best_lap_time ?? null)
              : null;
            const requestedFastestLapTime = requestedFastestLap
              ? (raw.fastestLapTime ?? raw.fastest_lap_time ?? requestedBestLapTime ?? data.fastestLapTime ?? null)
              : null;

            const computed = calculateDriverRacePoints(
              {
                qualifyingPosition: null,
                finishPosition: raw.finishPosition,
                status,
                fastestLap: requestedFastestLap,
                fastestLapTime: requestedFastestLapTime,
                bestLapTime: isHuman ? (requestedBestLapTime || requestedFastestLapTime) : null
              },
              champScoringConfig
            );

            // Bots nunca armazenam best_lap_time; humanos sincronizam com fastestLapTime quando forem o autor da VR
            const persistedBestLapTime = isHuman
              ? (computed.bestLapTime || (computed.fastestLap ? computed.fastestLapTime : null))
              : null;
            const persistedFastestLapTime = computed.fastestLap
              ? (computed.fastestLapTime || persistedBestLapTime || null)
              : null;

            requireValue(!seenFinishPositions.has(computed.finishPosition), 'DUPLICATE_FINISH_POSITION', 409);
            seenFinishPositions.add(computed.finishPosition);

            if (computed.fastestLap) {
              fastestLapCount += 1;
              requireValue(fastestLapCount <= 1, 'MULTIPLE_FASTEST_LAPS', 409);
            }

            return {
              driverId,
              ...computed,
              fastestLapTime: persistedFastestLapTime,
              bestLapTime: persistedBestLapTime
            };
          });

          const existingResult = this.sql.exec(
            'SELECT id FROM RaceResults WHERE championship_id = ? AND round_id = ?',
            champId,
            roundId
          ).toArray()[0];

          const resultId = existingResult?.id || `res-${crypto.randomUUID().slice(0, 12)}`;
          const resultDate = data.date
            ? sanitizeText(String(data.date), 32)
            : new Date(now).toISOString().slice(0, 10);
          const processingStatus = effectiveMode === 'QUALIFYING_ONLY' ? 'QUALIFYING_RECORDED' : 'CONFIRMED';
          const rawSubmitter =
            typeof data.submittedBy === 'string' && data.submittedBy.trim()
              ? data.submittedBy
              : (typeof actorName === 'string' ? actorName : '');
          const submittedBy = rawSubmitter ? sanitizeText(rawSubmitter, 60, true) || null : null;

          if (existingResult) {
            this.sql.exec('DELETE FROM RacePositions WHERE race_result_id = ?', resultId);
            this.sql.exec(
              'UPDATE RaceResults SET date = ?, processing_status = ?, submitted_by = ? WHERE id = ?',
              resultDate,
              processingStatus,
              submittedBy,
              resultId
            );
          } else {
            this.sql.exec(
              `INSERT INTO RaceResults (id, championship_id, round_id, date, processing_status, submitted_by)
               VALUES (?, ?, ?, ?, ?, ?)`,
              resultId,
              champId,
              roundId,
              resultDate,
              processingStatus,
              submittedBy
            );
          }

          for (const row of normalizedRows) {
            this.sql.exec(
              `INSERT INTO RacePositions (
                 id, race_result_id, driver_id, qualifying_position, finish_position,
                 status, base_points, fastest_lap, fastest_lap_time, best_lap_time,
                 fastest_lap_points, total_points
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              `pos-${crypto.randomUUID().slice(0, 12)}`,
              resultId,
              row.driverId,
              row.qualifyingPosition,
              row.finishPosition,
              row.status,
              row.basePoints,
              row.fastestLap ? 1 : 0,
              row.fastestLap ? (row.fastestLapTime || null) : null,
              row.bestLapTime || null,
              row.fastestLapPoints,
              row.totalPoints
            );
          }

          if (data.date) {
            this.sql.exec(
              'UPDATE ChampionshipRounds SET race_date = COALESCE(race_date, ?) WHERE id = ?',
              resultDate,
              roundId
            );
          }

          this.recomputeCalendarStatuses(champId);
          event = {
            type: 'round-result-saved',
            roundId,
            resultId,
            processingStatus,
            submittedBy,
            actorName: submittedBy || actorName
          };
          break;
        }

        case 'delete-round-result': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const roundId = sanitizeText(data.roundId, 64);
          this.sql.exec(
            'DELETE FROM RaceResults WHERE championship_id = ? AND round_id = ?',
            champId,
            roundId
          );
          this.recomputeCalendarStatuses(champId);
          event = { type: 'round-result-deleted', roundId, actorName };
          break;
        }

        case 'prepare-vision-upload': {
          const champId = sanitizeText(data.championshipId || this.getActiveChampionshipId(), 64);
          const roundId = data.roundId ? sanitizeText(String(data.roundId), 64) : null;
          if (roundId) {
            const round = this.sql.exec(
              'SELECT id FROM ChampionshipRounds WHERE id = ? AND championship_id = ?',
              roundId,
              champId
            ).toArray()[0];
            requireValue(round, 'NOT_FOUND', 404, 'Selecione uma etapa cadastrada no calendário.');

            const activeLock = this.sql.exec(
              'SELECT locked_by FROM RoundSubmissionLocks WHERE round_id = ? AND expires_at > ?',
              roundId,
              now
            ).toArray()[0];
            requireValue(!activeLock, 'ROUND_LOCKED', 409);
          }

          validateVisionUploadDescriptor({
            roundId,
            captureScope: 'RACE',
            images: data.images
          });

          const imageCount = data.images.length;
          extraResult = {
            status: 'READY_FOR_GEMINI_VISION',
            roundId,
            captureScope: 'RACE',
            imagesReceivedInMemory: imageCount,
            imagesDiscardedImmediately: true,
            persistedInDatabase: false,
            pipelineSteps: VISION_PIPELINE_STEPS
          };
          break;
        }

        default:
          throw new AppError('BAD_PAYLOAD', `Comando desconhecido: ${type}`, 400);
      }

      if (event) {
        const nextVersion = this.bumpVersion();
        this.sql.exec(
          `INSERT INTO ProcessedRequests (request_id, fingerprint, version, created_at)
           VALUES (?, ?, ?, ?)`,
          id,
          fingerprint,
          nextVersion,
          now
        );
        this.sql.exec(
          `DELETE FROM ProcessedRequests
           WHERE request_id NOT IN (
             SELECT request_id FROM ProcessedRequests ORDER BY created_at DESC LIMIT 256
           )`
        );
      }
    });

    if (deletedChampionship) {
      for (const ws of this.ctx.getWebSockets()) {
        this.sendWs(ws, {
          v: PROTOCOL_VERSION,
          type: 'deleted',
          event
        });
      }
      return {
        duplicate: false,
        changed: true,
        event,
        extra: extraResult,
        state: null
      };
    }

    const state = this.buildSnapshot();
    if (event) {
      this.broadcast(state, event);
    }

    return {
      duplicate: false,
      changed: Boolean(event),
      event,
      extra: extraResult,
      state
    };
  }

  sendWs(ws, payload) {
    try {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(payload));
      }
    } catch {
      // Ignora socket desconectado durante envio
    }
  }

  broadcast(state = null, event = null) {
    if (!state && !this.isInitialized()) return;
    const snapshot = state || this.buildSnapshot();
    for (const ws of this.ctx.getWebSockets()) {
      this.sendWs(ws, {
        v: PROTOCOL_VERSION,
        type: 'state',
        state: snapshot,
        event
      });
    }
  }

  async createChampionshipHttp(payload) {
    return this.ctx.blockConcurrencyWhile(async () => this.initializeNewChampionship(payload));
  }

  async handleHttpAction(payload) {
    return this.ctx.blockConcurrencyWhile(async () => this.executeCommand(payload));
  }

  async getStateHttp(championshipId = null) {
    return this.ctx.blockConcurrencyWhile(async () => this.buildSnapshot(championshipId));
  }

  async acquireVisionContext({ lockId, championshipId = null, roundId = null }) {
    return this.ctx.blockConcurrencyWhile(async () => {
      requireValue(this.isInitialized(), 'CHAMPIONSHIP_NOT_FOUND', 404);
      const safeLockId = validateRequestId(lockId);
      const champId = sanitizeText(championshipId || this.getActiveChampionshipId(), 64);
      const safeRoundId = roundId ? sanitizeText(String(roundId), 64) : null;
      let contextData = null;

      this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        this.sql.exec('DELETE FROM RoundSubmissionLocks WHERE expires_at <= ?', now);

        const champRow = this.sql.exec(
          'SELECT scoring_config, fastest_lap_point_enabled FROM Championships WHERE id = ?',
          champId
        ).toArray()[0];
        const champScoringConfig = resolveChampionshipScoringConfig(
          champRow?.scoring_config,
          champRow?.fastest_lap_point_enabled
        );

        const allRoundsRaw = this.sql.exec(
          `SELECT r.id, r.round_number, r.status, r.circuit_id,
                  c.short_name, c.name AS circuit_name, c.grand_prix, c.country, c.flag, c.is_inverted
           FROM ChampionshipRounds r
           INNER JOIN Circuits c ON c.id = r.circuit_id
           WHERE r.championship_id = ?
           ORDER BY r.sort_order ASC, r.round_number ASC`,
          champId
        ).toArray();

        const rounds = allRoundsRaw.map((r) => {
          const catalog = CIRCUITS_BY_ID[r.circuit_id] || null;
          return {
            id: r.id,
            roundNumber: r.round_number,
            status: r.status,
            isOpen: r.status !== 'COMPLETED',
            circuitId: r.circuit_id,
            shortName: r.short_name || catalog?.shortName || r.circuit_name,
            circuitName: r.short_name || r.circuit_name,
            grandPrix: r.grand_prix,
            country: r.country,
            flag: r.flag || catalog?.flag || '🏁',
            isInverted: Boolean(r.is_inverted || catalog?.isInverted),
            aliases: catalog?.aliases || []
          };
        });

        let selectedRound = null;
        if (safeRoundId) {
          selectedRound = rounds.find((r) => r.id === safeRoundId) || null;
          requireValue(selectedRound, 'NOT_FOUND', 404, 'Selecione uma etapa válida cadastrada no calendário.');
        }

        const lockKey = safeRoundId || '__auto_vision__';
        const activeLock = this.sql.exec(
          'SELECT locked_by FROM RoundSubmissionLocks WHERE round_id = ? AND expires_at > ?',
          lockKey,
          now
        ).toArray()[0];
        requireValue(!activeLock || activeLock.locked_by === safeLockId, 'ROUND_LOCKED', 409);

        this.sql.exec(
          `INSERT INTO RoundSubmissionLocks (round_id, locked_by, expires_at)
           VALUES (?, ?, ?)
           ON CONFLICT(round_id) DO UPDATE SET locked_by = excluded.locked_by, expires_at = excluded.expires_at`,
          lockKey,
          safeLockId,
          now + 60000
        );

        const participants = this.sql.exec(
          `SELECT id, name, photo_name, driver_id AS driverId
           FROM Participants
           WHERE championship_id = ? AND status = 'ACTIVE'`,
          champId
        ).toArray().map((p) => ({
          id: p.id,
          name: p.photo_name || p.name,
          photoName: p.photo_name || p.name,
          driverId: p.driverId
        }));

        contextData = {
          championshipId: champId,
          code: this.getChampionshipCode(),
          lockKey,
          round: selectedRound,
          rounds,
          participants,
          fastestLapPointEnabled: champScoringConfig.fastestLapPointEnabled
        };
      });

      return contextData;
    });
  }

  async releaseVisionLock({ lockId, lockKey = null, roundId = null }) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const targetKey = lockKey || roundId;
      if (!lockId || !targetKey) return { released: false };
      this.sql.exec(
        'DELETE FROM RoundSubmissionLocks WHERE round_id = ? AND locked_by = ?',
        String(targetKey),
        String(lockId)
      );
      return { released: true };
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/v1/ws') {
      if (!this.isInitialized()) {
        return Response.json(
          { v: PROTOCOL_VERSION, code: 'CHAMPIONSHIP_NOT_FOUND', message: 'Campeonato não encontrado para este código.' },
          { status: 404 }
        );
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Cabeçalho Upgrade: websocket obrigatório.', { status: 426 });
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        connectionId: crypto.randomUUID(),
        connectedAt: Date.now(),
        windowStart: Date.now(),
        messageCount: 0
      });

      const initialState = this.buildSnapshot();
      this.sendWs(server, {
        v: PROTOCOL_VERSION,
        type: 'connected',
        state: initialState
      });
      this.broadcast(initialState, { type: 'presence-updated' });
      return new Response(null, { status: 101, webSocket: client });
    }

    return Response.json({ code: 'NOT_FOUND', message: 'Rota interna inválida.' }, { status: 404 });
  }

  async webSocketMessage(ws, raw) {
    return this.ctx.blockConcurrencyWhile(async () => {
      let envelope = null;
      try {
        const attachment = ws.deserializeAttachment() || {
          connectionId: crypto.randomUUID(),
          connectedAt: Date.now(),
          windowStart: Date.now(),
          messageCount: 0
        };
        const now = Date.now();
        if (now - attachment.windowStart >= 10000) {
          attachment.windowStart = now;
          attachment.messageCount = 0;
        }
        attachment.messageCount += 1;
        ws.serializeAttachment(attachment);
        requireValue(attachment.messageCount <= 40, 'RATE_LIMIT', 429);

        envelope = parseWsEnvelope(raw);
        const outcome = this.executeCommand(envelope);
        this.sendWs(ws, {
          v: PROTOCOL_VERSION,
          type: 'ack',
          id: envelope.id,
          duplicate: outcome.duplicate,
          extra: outcome.extra || null,
          event: outcome.event,
          state: outcome.state
        });
      } catch (error) {
        const payload = formatError(error, envelope?.id || null);
        if (error instanceof AppError && error.code === 'STALE_STATE' && this.isInitialized()) {
          payload.state = this.buildSnapshot();
        }
        this.sendWs(ws, payload);
      }
    });
  }

  async webSocketClose(ws, code) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        ws.close(code === 1006 ? 1000 : code, 'Conexão encerrada');
      } catch {
        // Socket já encerrado
      }
      if (this.isInitialized()) {
        this.broadcast(null, { type: 'presence-updated' });
      }
    });
  }

  async webSocketError(ws) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        ws.close(1011, 'Erro de transporte');
      } catch {
        // Socket já encerrado
      }
      if (this.isInitialized()) {
        this.broadcast(null, { type: 'presence-updated' });
      }
    });
  }
}
