// Modelagem SQLite do Durable Object isolado por campeonato para o F1 25 Campeonato.
// Nenhuma imagem ou binário é armazenado no SQLite (as fotos são processadas em memória e descartadas).

import { TEAMS_2025, DRIVERS_2025 } from '../../shared/grid-2025.mjs';
import { CIRCUITS_CATALOG } from '../../shared/circuits.mjs';

export const DEFAULT_CHAMPIONSHIP_ID = 'champ-f125-oficial';

export function initializeDatabase(sql, transactionSync) {
  sql.exec('PRAGMA foreign_keys = ON;');

  sql.exec(`
    CREATE TABLE IF NOT EXISTS HubMeta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ProcessedRequests (
      request_id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS RoundSubmissionLocks (
      round_id TEXT PRIMARY KEY,
      locked_by TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Championships (
      id TEXT PRIMARY KEY,
      code TEXT,
      name TEXT NOT NULL,
      season INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'PLANNED', 'FINISHED')),
      scoring_config TEXT NOT NULL,
      fastest_lap_point_enabled INTEGER NOT NULL DEFAULT 1 CHECK(fastest_lap_point_enabled IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Teams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      primary_color TEXT NOT NULL,
      secondary_colors TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Drivers (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      car_number INTEGER NOT NULL,
      name TEXT NOT NULL,
      nationality TEXT NOT NULL,
      flag TEXT NOT NULL,
      team_id TEXT NOT NULL REFERENCES Teams(id) ON UPDATE CASCADE,
      available INTEGER NOT NULL DEFAULT 1 CHECK(available IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS Participants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      photo_name TEXT,
      driver_id TEXT NOT NULL REFERENCES Drivers(id) ON UPDATE CASCADE,
      championship_id TEXT NOT NULL REFERENCES Championships(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'INACTIVE')),
      UNIQUE(championship_id, driver_id)
    );

    CREATE TABLE IF NOT EXISTS Circuits (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      short_name TEXT,
      name TEXT NOT NULL,
      grand_prix TEXT NOT NULL,
      country TEXT NOT NULL,
      flag TEXT NOT NULL,
      is_inverted INTEGER NOT NULL DEFAULT 0 CHECK(is_inverted IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS ChampionshipRounds (
      id TEXT PRIMARY KEY,
      championship_id TEXT NOT NULL REFERENCES Championships(id) ON DELETE CASCADE,
      circuit_id TEXT NOT NULL REFERENCES Circuits(id) ON UPDATE CASCADE,
      round_number INTEGER NOT NULL,
      sort_order INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('COMPLETED', 'NEXT', 'UPCOMING')),
      race_date TEXT
    );

    CREATE TABLE IF NOT EXISTS RaceResults (
      id TEXT PRIMARY KEY,
      championship_id TEXT NOT NULL REFERENCES Championships(id) ON DELETE CASCADE,
      round_id TEXT NOT NULL UNIQUE REFERENCES ChampionshipRounds(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      processing_status TEXT NOT NULL CHECK(processing_status IN ('QUALIFYING_RECORDED', 'CONFIRMED', 'PENDING_REVIEW')),
      submitted_by TEXT,
      UNIQUE(championship_id, round_id)
    );

    CREATE TABLE IF NOT EXISTS RacePositions (
      id TEXT PRIMARY KEY,
      race_result_id TEXT NOT NULL REFERENCES RaceResults(id) ON DELETE CASCADE,
      driver_id TEXT NOT NULL REFERENCES Drivers(id) ON UPDATE CASCADE,
      qualifying_position INTEGER CHECK(qualifying_position IS NULL OR (qualifying_position >= 1 AND qualifying_position <= 20)),
      finish_position INTEGER NOT NULL CHECK(finish_position >= 1 AND finish_position <= 20),
      status TEXT NOT NULL CHECK(status IN ('FINISHED', 'DNF', 'DSQ', 'DNS')),
      base_points INTEGER NOT NULL DEFAULT 0,
      fastest_lap INTEGER NOT NULL DEFAULT 0 CHECK(fastest_lap IN (0, 1)),
      fastest_lap_time TEXT,
      best_lap_time TEXT,
      fastest_lap_points INTEGER NOT NULL DEFAULT 0,
      total_points INTEGER NOT NULL DEFAULT 0,
      UNIQUE(race_result_id, driver_id),
      UNIQUE(race_result_id, finish_position),
      UNIQUE(race_result_id, qualifying_position)
    );

    CREATE INDEX IF NOT EXISTS idx_participants_champ ON Participants(championship_id);
    CREATE INDEX IF NOT EXISTS idx_rounds_champ_order ON ChampionshipRounds(championship_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_results_champ ON RaceResults(championship_id);
    CREATE INDEX IF NOT EXISTS idx_positions_result ON RacePositions(race_result_id);
    CREATE INDEX IF NOT EXISTS idx_positions_driver ON RacePositions(driver_id);
  `);

  // Migrações seguras para bancos SQLite existentes
  const champCols = sql.exec("SELECT name FROM pragma_table_info('Championships')").toArray();
  if (!champCols.some((c) => c.name === 'code')) {
    sql.exec('ALTER TABLE Championships ADD COLUMN code TEXT;');
  }
  if (!champCols.some((c) => c.name === 'fastest_lap_point_enabled')) {
    sql.exec('ALTER TABLE Championships ADD COLUMN fastest_lap_point_enabled INTEGER NOT NULL DEFAULT 1;');
  }

  const partCols = sql.exec("SELECT name FROM pragma_table_info('Participants')").toArray();
  if (!partCols.some((c) => c.name === 'photo_name')) {
    sql.exec('ALTER TABLE Participants ADD COLUMN photo_name TEXT;');
  }

  const circuitCols = sql.exec("SELECT name FROM pragma_table_info('Circuits')").toArray();
  if (!circuitCols.some((c) => c.name === 'short_name')) {
    sql.exec('ALTER TABLE Circuits ADD COLUMN short_name TEXT;');
  }
  if (!circuitCols.some((c) => c.name === 'is_inverted')) {
    sql.exec('ALTER TABLE Circuits ADD COLUMN is_inverted INTEGER NOT NULL DEFAULT 0;');
  }

  const raceResultCols = sql.exec("SELECT name FROM pragma_table_info('RaceResults')").toArray();
  if (!raceResultCols.some((c) => c.name === 'submitted_by')) {
    sql.exec('ALTER TABLE RaceResults ADD COLUMN submitted_by TEXT;');
  }

  const racePosCols = sql.exec("SELECT name FROM pragma_table_info('RacePositions')").toArray();
  if (!racePosCols.some((c) => c.name === 'fastest_lap_time')) {
    sql.exec('ALTER TABLE RacePositions ADD COLUMN fastest_lap_time TEXT;');
  }
  if (!racePosCols.some((c) => c.name === 'best_lap_time')) {
    sql.exec('ALTER TABLE RacePositions ADD COLUMN best_lap_time TEXT;');
  }

  transactionSync(() => {
    for (const team of TEAMS_2025) {
      sql.exec(
        `INSERT INTO Teams (id, name, primary_color, secondary_colors)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           primary_color = excluded.primary_color,
           secondary_colors = excluded.secondary_colors`,
        team.id,
        team.name,
        team.primaryColor,
        JSON.stringify(team.secondaryColors)
      );
    }

    for (const driver of DRIVERS_2025) {
      sql.exec(
        `INSERT INTO Drivers (id, code, car_number, name, nationality, flag, team_id, available)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           code = excluded.code,
           car_number = excluded.car_number,
           name = excluded.name,
           nationality = excluded.nationality,
           flag = excluded.flag,
           team_id = excluded.team_id`,
        driver.id,
        driver.code,
        driver.carNumber,
        driver.name,
        driver.nationality,
        driver.flag,
        driver.teamId,
        driver.available ? 1 : 0
      );
    }

    for (const circuit of CIRCUITS_CATALOG) {
      sql.exec(
        `INSERT INTO Circuits (id, slug, short_name, name, grand_prix, country, flag, is_inverted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           slug = excluded.slug,
           short_name = excluded.short_name,
           name = excluded.name,
           grand_prix = excluded.grand_prix,
           country = excluded.country,
           flag = excluded.flag,
           is_inverted = excluded.is_inverted`,
        circuit.id,
        circuit.slug,
        circuit.shortName,
        circuit.name,
        circuit.grandPrix,
        circuit.country,
        circuit.flag,
        circuit.isInverted ? 1 : 0
      );
    }

    const versionRow = sql.exec('SELECT value FROM HubMeta WHERE key = ?', 'version').toArray()[0];
    if (!versionRow) {
      sql.exec('INSERT INTO HubMeta (key, value) VALUES (?, ?)', 'version', '1');
    }
  });
}
