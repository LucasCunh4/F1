// Aplicativo principal F1 25 Campeonato.
// Navegação mobile-first em 4 áreas: Início, Calendário, Estatísticas e Enviar resultado.

import { TEAMS_2025, DRIVERS_2025, enrichDriverWithTeam, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import { CIRCUITS_CATALOG } from '../../shared/circuits.mjs';
import {
  RACE_STATUSES,
  calculateDriverRacePoints,
  computeParticipantStatistics
} from '../../shared/scoring.mjs';
import {
  MAX_VISION_IMAGES,
  VISION_CAPTURE_SCOPES,
  VISION_PIPELINE_STEPS,
  validateVisionUploadDescriptor
} from '../../shared/vision-contract.mjs';
import {
  getServerBaseUrl,
  setServerBaseUrlOverride,
  getClientActorLabel,
  setClientActorLabel
} from './config.mjs';
import { createRealtimeClient } from './connection.mjs';
import { buildIsolatedDemoState } from './demo-data.mjs';
import { renderPositionDistributionSvg, renderPerformanceEvolutionSvg } from './charts.mjs';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateBr(isoDate) {
  if (!isoDate) return 'Data a definir';
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatChampStatus(status) {
  if (status === 'ACTIVE') return 'Em andamento';
  if (status === 'FINISHED') return 'Encerrado';
  return 'Planejado';
}

function formatRoundStatus(status) {
  if (status === 'COMPLETED') return { label: 'Realizada', cls: 'status-completed' };
  if (status === 'NEXT') return { label: 'Próxima', cls: 'status-next' };
  return { label: 'Futura', cls: 'status-upcoming' };
}

function createEmptyFallbackState() {
  const teams = TEAMS_2025.map((t) => ({ ...t, secondaryColors: [...t.secondaryColors] }));
  const drivers = DRIVERS_2025.map((d) => enrichDriverWithTeam(d, TEAMS_BY_ID));
  return {
    v: 1,
    source: 'UNSYNCED_PLACEHOLDER',
    isDemo: false,
    version: 0,
    championships: [],
    activeChampionship: {
      id: 'offline-placeholder',
      name: 'Campeonato F1 25',
      season: 2025,
      status: 'ACTIVE'
    },
    teams,
    drivers,
    circuits: [...CIRCUITS_CATALOG],
    participants: [],
    rounds: [],
    standings: drivers.map((d, idx) => ({
      position: idx + 1,
      driverId: d.id,
      code: d.code,
      carNumber: d.carNumber,
      driverName: d.name,
      nationality: d.nationality,
      flag: d.flag,
      teamId: d.teamId,
      teamName: d.teamName,
      teamColor: d.teamColor,
      isParticipant: false,
      participantName: null,
      totalPoints: 0,
      wins: 0,
      podiums: 0,
      poles: 0,
      fastestLaps: 0,
      racesDisputed: 0,
      gapToLeader: 0,
      tieBreakNote: null
    })),
    participantProfiles: []
  };
}

const client = createRealtimeClient();
const demoDataset = buildIsolatedDemoState();

const uiState = {
  activeTab: 'home', // 'home' | 'calendar' | 'stats' | 'submit'
  demoMode: false,
  standingsFilter: 'ALL', // 'ALL' | 'PARTICIPANTS'
  calendarEditMode: false,
  selectedParticipantId: null,
  selectedCircuitFilterId: '',
  evolutionChartMode: 'points', // 'points' | 'position'
  roundDetailModalId: null,
  roundDetailTab: 'RACE', // 'RACE' | 'QUALIFYING'
  leagueModalOpen: false,

  // Aba 4: Enviar resultado
  submitRoundId: '',
  submitCaptureScope: 'RACE',
  visionPhotos: [null, null], // [{ file, url, name, mimeType, sizeBytes, width, height }]
  visionFeedback: null,
  manualEditorOpen: false,
  manualSessionMode: 'FULL', // 'FULL' | 'QUALIFYING_ONLY'
  manualRows: [] // 20 linhas editáveis
};

let toastTimer = null;
function showToast(message) {
  const el = document.getElementById('appToast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 3800);
}

function getActiveData() {
  if (uiState.demoMode) {
    return demoDataset;
  }
  return client.current.state || createEmptyFallbackState();
}

function buildDefaultManualRows(data, roundId) {
  const round = data.rounds.find((r) => r.id === roundId) || null;
  if (round?.result?.positions?.length === 20) {
    return [...round.result.positions]
      .sort((a, b) => a.finishPosition - b.finishPosition)
      .map((pos) => ({
        driverId: pos.driverId,
        qualifyingPosition: pos.qualifyingPosition ?? '',
        finishPosition: pos.finishPosition,
        status: pos.status || 'FINISHED',
        fastestLap: Boolean(pos.fastestLap)
      }));
  }
  return data.drivers.map((d, idx) => ({
    driverId: d.id,
    qualifyingPosition: idx + 1,
    finishPosition: idx + 1,
    status: 'FINISHED',
    fastestLap: false
  }));
}

function syncManualRowsWithRound(forceReset = false) {
  const data = getActiveData();
  if (!uiState.submitRoundId || !data.rounds.some((r) => r.id === uiState.submitRoundId)) {
    const preferred =
      data.rounds.find((r) => r.status === 'NEXT') ||
      data.rounds[0] ||
      null;
    uiState.submitRoundId = preferred ? preferred.id : '';
    forceReset = true;
  }
  if (forceReset || uiState.manualRows.length !== 20) {
    uiState.manualRows = buildDefaultManualRows(data, uiState.submitRoundId);
  }
}

function renderHeader() {
  const data = getActiveData();
  const conn = client.current;
  const champ = data.activeChampionship;

  document.getElementById('headerChampionshipName').textContent =
    champ?.name || 'Campeonato F1 25';
  document.getElementById('headerSeasonBadge').textContent =
    `TEMPORADA ${champ?.season || 2025} · ${formatChampStatus(champ?.status).toUpperCase()}`;

  const demoBanner = document.getElementById('demoBanner');
  const toggleDemoBtn = document.getElementById('toggleDemoBtn');
  const toggleDemoLabel = document.getElementById('toggleDemoLabel');

  if (uiState.demoMode) {
    demoBanner.classList.remove('hidden');
    toggleDemoBtn.classList.add('active-demo');
    toggleDemoLabel.textContent = 'Demo Ativo';
  } else {
    demoBanner.classList.add('hidden');
    toggleDemoBtn.classList.remove('active-demo');
    toggleDemoLabel.textContent = 'Modo Demo';
  }

  const syncPill = document.getElementById('syncStatusPill');
  const syncText = document.getElementById('syncStatusText');
  syncPill.className = 'sync-pill';

  if (uiState.demoMode) {
    syncPill.classList.add('sync-demo');
    syncText.textContent = 'DEMONSTRAÇÃO';
  } else if (conn.status === 'connected') {
    syncPill.classList.add('sync-live');
    const peers = data.connectedClients || 1;
    syncText.textContent = peers > 1 ? `AO VIVO · ${peers} ONLINE` : 'AO VIVO · WS';
  } else if (conn.status === 'http-ready') {
    syncPill.classList.add('sync-live');
    syncText.textContent = 'SINCRONIZADO';
  } else if (conn.status === 'connecting' || conn.status === 'reconnecting') {
    syncPill.classList.add('sync-connecting');
    syncText.textContent = 'SINCRONIZANDO...';
  } else if (conn.status === 'unconfigured') {
    syncPill.classList.add('sync-offline');
    syncText.textContent = 'CONFIGURAR SERVIDOR';
  } else {
    syncPill.classList.add('sync-offline');
    syncText.textContent = 'SEM CONEXÃO';
  }
}

/* ==========================================================================
   1. TELA INÍCIO — CAMPEONATO E CLASSIFICAÇÃO GERAL
   ========================================================================== */
function renderHomeView() {
  const container = document.getElementById('view-home');
  const data = getActiveData();
  const standings = data.standings || [];
  const completedRounds = data.rounds.filter((r) => r.status === 'COMPLETED');
  const nextRound = data.rounds.find((r) => r.status === 'NEXT') || null;
  const lastCompletedRound = completedRounds.length > 0
    ? completedRounds[completedRounds.length - 1]
    : null;

  const leader = standings[0] || null;
  const second = standings[1] || null;
  const third = standings[2] || null;

  const filteredStandings =
    uiState.standingsFilter === 'PARTICIPANTS'
      ? standings.filter((row) => row.isParticipant)
      : standings;

  const hasOfficialConnection = uiState.demoMode || Boolean(client.current.state);

  const connectionCallout = !hasOfficialConnection
    ? `
      <div class="card" style="margin-bottom:14px;border-color:rgba(239,68,68,0.35)">
        <span class="section-kicker">FONTE OFICIAL COMPARTILHADA</span>
        <h2 class="section-title" style="font-size:1.02rem">Servidor oficial não conectado</h2>
        <p style="margin:6px 0 12px;font-size:0.84rem;color:var(--text-secondary)">
          Este aplicativo nunca grava resultados oficiais apenas no aparelho local. Conecte ao Cloudflare Worker em <strong>Pilotos &amp; Liga</strong> ou ative o <strong>Modo Demo</strong> para explorar todos os gráficos e recursos visuais.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-primary" data-action="open-league-modal">Configurar Servidor / Liga</button>
          <button type="button" class="btn btn-sm btn-secondary" data-action="enable-demo">Explorar Dados Demonstrativos</button>
        </div>
      </div>
    `
    : '';

  const leaderHtml = leader
    ? `
      <div class="podium-grid">
        <article class="leader-card" style="--team-color:${escapeHtml(leader.teamColor)}">
          <span class="leader-team-bar"></span>
          <span class="leader-number-watermark">#${escapeHtml(leader.carNumber)}</span>
          <div class="leader-top">
            <div style="display:flex;align-items:center;gap:8px">
              <span class="pos-badge pos-1">P1 · LÍDER</span>
              ${leader.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(leader.participantName)}</span>` : ''}
            </div>
            <span class="season-tag">CLASSIFICAÇÃO GERAL</span>
          </div>
          <h2 class="leader-driver">
            <span>${escapeHtml(leader.flag)}</span>
            <span>${escapeHtml(leader.driverName)}</span>
          </h2>
          <div class="team-inline" style="--team-color:${escapeHtml(leader.teamColor)}">
            <span class="team-dot"></span>
            <span>${escapeHtml(leader.teamName)}</span>
          </div>
          <div class="leader-stats-row">
            <div class="leader-points-big tabular">
              ${leader.totalPoints}<small>PTS</small>
            </div>
            <div class="leader-mini-metrics">
              <span>Vitórias: <strong>${leader.wins}</strong></span>
              <span>Pódios: <strong>${leader.podiums}</strong></span>
              <span>Poles: <strong>${leader.poles || 0}</strong></span>
            </div>
          </div>
        </article>

        <div class="chasers-row">
          ${[second, third].map((entry, idx) => {
            if (!entry) return '';
            const posNum = idx + 2;
            return `
              <article class="chaser-card" style="--team-color:${escapeHtml(entry.teamColor)}">
                <span class="leader-team-bar"></span>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                  <span class="pos-badge pos-${posNum}">P${posNum}</span>
                  ${entry.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(entry.participantName)}</span>` : `<span class="season-tag">IA</span>`}
                </div>
                <h3 class="chaser-name">${escapeHtml(entry.flag)} ${escapeHtml(entry.driverName)}</h3>
                <div class="team-inline" style="--team-color:${escapeHtml(entry.teamColor)};font-size:0.78rem">
                  <span class="team-dot"></span>
                  <span>${escapeHtml(entry.teamName)}</span>
                </div>
                <div class="chaser-bottom">
                  <span class="chaser-pts tabular">${entry.totalPoints} <small style="font-size:0.7rem;color:var(--text-muted)">PTS</small></span>
                  <span class="tabular" style="font-size:0.74rem;color:var(--text-muted)">
                    ${entry.gapToLeader > 0 ? `-${entry.gapToLeader} pts` : 'Empatado'} · ${entry.wins}V / ${entry.podiums}P
                  </span>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `
    : '';

  const nextRaceCard = nextRound
    ? `
      <article class="race-spotlight-card">
        <div>
          <div class="race-spotlight-top">
            <span class="section-kicker">PRÓXIMA CORRIDA</span>
            <span class="round-status-badge status-next">ETAPA ${nextRound.roundNumber}</span>
          </div>
          <h3 class="race-circuit-title">${escapeHtml(nextRound.circuit?.flag || '🏁')} ${escapeHtml(nextRound.circuit?.grandPrix || 'Etapa')}</h3>
          <p class="race-circuit-sub">${escapeHtml(nextRound.circuit?.name || '')} · ${escapeHtml(formatDateBr(nextRound.raceDate))}</p>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--line-subtle)">
          <span style="font-size:0.76rem;color:var(--text-muted)">Classificação + Corrida Principal</span>
          <button type="button" class="btn btn-xs btn-secondary" data-action="jump-submit-round" data-round-id="${escapeHtml(nextRound.id)}">Registrar Etapa</button>
        </div>
      </article>
    `
    : `
      <article class="race-spotlight-card">
        <div>
          <div class="race-spotlight-top">
            <span class="section-kicker">PRÓXIMA CORRIDA</span>
            <span class="round-status-badge status-upcoming">CALENDÁRIO</span>
          </div>
          <h3 class="race-circuit-title">Nenhuma etapa pendente</h3>
          <p class="race-circuit-sub">Adicione e organize as pistas na aba Calendário para definir a sequência do campeonato.</p>
        </div>
        <div>
          <button type="button" class="btn btn-xs btn-secondary" data-action="switch-tab" data-tab="calendar">Configurar Calendário</button>
        </div>
      </article>
    `;

  const lastRaceCard = lastCompletedRound
    ? `
      <article class="race-spotlight-card">
        <div>
          <div class="race-spotlight-top">
            <span class="section-kicker" style="color:var(--emerald)">ÚLTIMA CORRIDA REALIZADA</span>
            <span class="round-status-badge status-completed">ETAPA ${lastCompletedRound.roundNumber}</span>
          </div>
          <h3 class="race-circuit-title">${escapeHtml(lastCompletedRound.circuit?.flag || '🏁')} ${escapeHtml(lastCompletedRound.circuit?.grandPrix || 'Etapa')}</h3>
          <p class="race-circuit-sub">
            🏆 Vencedor: <strong>${escapeHtml(lastCompletedRound.result?.winnerDriver?.driverName || '—')}</strong>
            ${lastCompletedRound.result?.poleDriver ? ` · Pole: ${escapeHtml(lastCompletedRound.result.poleDriver.driverCode)}` : ''}
          </p>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:8px;border-top:1px solid var(--line-subtle)">
          <span style="font-size:0.76rem;color:var(--text-muted)">${escapeHtml(formatDateBr(lastCompletedRound.raceDate))}</span>
          <button type="button" class="btn btn-xs btn-outline" data-action="open-round-detail" data-round-id="${escapeHtml(lastCompletedRound.id)}">Ver Resultado</button>
        </div>
      </article>
    `
    : `
      <article class="race-spotlight-card">
        <div>
          <div class="race-spotlight-top">
            <span class="section-kicker" style="color:var(--text-muted)">ÚLTIMA CORRIDA REALIZADA</span>
            <span class="round-status-badge status-upcoming">AGUARDANDO ESTREIA</span>
          </div>
          <h3 class="race-circuit-title">Temporada ainda sem corridas</h3>
          <p class="race-circuit-sub">Assim que a 1ª etapa for registrada, o resumo oficial e o vencedor aparecerão aqui.</p>
        </div>
        ${!uiState.demoMode ? `<div><button type="button" class="btn btn-xs btn-ghost" data-action="enable-demo">Ver Exemplo em Modo Demo</button></div>` : ''}
      </article>
    `;

  const rowsHtml = filteredStandings.length > 0
    ? filteredStandings.map((row) => `
        <div class="standings-row ${row.isParticipant ? 'is-human' : ''}" style="--team-color:${escapeHtml(row.teamColor)}">
          <div class="st-pos ${row.position <= 3 ? `top-${row.position}` : ''}">${row.position}</div>
          <div class="st-driver-cell">
            <span class="st-team-stripe"></span>
            <div class="st-driver-info">
              <div class="st-driver-line">
                <span>${escapeHtml(row.flag)}</span>
                <span class="st-driver-name">${escapeHtml(row.driverName)}</span>
                ${row.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(row.participantName)}</span>` : ''}
              </div>
              <div class="st-subline">
                <span>${escapeHtml(row.teamName)}</span>
                ${row.tieBreakNote ? `<span class="tiebreak-chip">• ${escapeHtml(row.tieBreakNote)}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="desktop-only" style="font-size:0.82rem;color:var(--text-secondary)">${escapeHtml(row.teamName)}</div>
          <div class="st-num">${row.wins}</div>
          <div class="st-num">${row.podiums}</div>
          <div class="st-num desktop-only">${row.gapToLeader === 0 ? '—' : `-${row.gapToLeader}`}</div>
          <div style="text-align:right">
            <span class="st-pts-pill">${row.totalPoints}</span>
          </div>
        </div>
      `).join('')
    : `
      <div class="empty-state" style="border:0">
        <h3>Nenhum participante vinculado ainda</h3>
        <p>Cadastre os participantes humanos e associe-os aos pilotos de 2025 para filtrar apenas os jogadores da liga.</p>
        <button type="button" class="btn btn-sm btn-primary" data-action="open-league-modal">Cadastrar Participantes</button>
      </div>
    `;

  container.innerHTML = `
    ${connectionCallout}

    <div class="champ-meta-strip">
      <div class="meta-tile accent-red">
        <span class="meta-label">Formato Oficial</span>
        <span class="meta-value">Qualifying + Corrida</span>
      </div>
      <div class="meta-tile">
        <span class="meta-label">Etapas Concluídas</span>
        <span class="meta-value tabular">${completedRounds.length} / ${data.rounds.length}</span>
      </div>
      <div class="meta-tile">
        <span class="meta-label">Participantes Humanos</span>
        <span class="meta-value tabular">${data.participants.length} <small style="font-size:0.75rem;color:var(--text-muted);font-weight:600">de 20 vagas</small></span>
      </div>
      <div class="meta-tile">
        <span class="meta-label">Critério de Desempate</span>
        <span class="meta-value" style="font-size:0.92rem">Oficial FIA (Pts → 1º..20º)</span>
      </div>
    </div>

    ${leaderHtml}

    <div class="race-pulse-grid">
      ${nextRaceCard}
      ${lastRaceCard}
    </div>

    <div class="section-header">
      <div>
        <span class="section-kicker">TEMPORADA ${escapeHtml(data.activeChampionship?.season || 2025)}</span>
        <h2 class="section-title">Classificação Geral de Pilotos</h2>
      </div>
      <div class="segmented-control" role="tablist" aria-label="Filtro da classificação">
        <button id="filterAllDriversBtn" type="button" class="seg-btn ${uiState.standingsFilter === 'ALL' ? 'active' : ''}" data-action="set-standings-filter" data-filter="ALL">
          Todos os pilotos (20)
        </button>
        <button id="filterParticipantsBtn" type="button" class="seg-btn ${uiState.standingsFilter === 'PARTICIPANTS' ? 'active' : ''}" data-action="set-standings-filter" data-filter="PARTICIPANTS">
          Apenas participantes (${data.participants.length})
        </button>
      </div>
    </div>

    <div class="standings-card">
      <div class="standings-header-row">
        <div style="text-align:center">POS</div>
        <div>PILOTO / PARTICIPANTE</div>
        <div class="desktop-only">EQUIPE</div>
        <div style="text-align:right" title="Vitórias">VIT</div>
        <div style="text-align:right" title="Pódios">PÓD</div>
        <div class="desktop-only" style="text-align:right" title="Diferença para o líder">DIF</div>
        <div style="text-align:right">PTS</div>
      </div>
      ${rowsHtml}
    </div>
  `;
}

/* ==========================================================================
   2. TELA CALENDÁRIO — ETAPAS EDITÁVEIS E CONSULTA DE RESULTADOS
   ========================================================================== */
function renderCalendarView() {
  const container = document.getElementById('view-calendar');
  const data = getActiveData();
  const rounds = data.rounds || [];
  const canEdit = !uiState.demoMode;
  const showEditor = canEdit && (uiState.calendarEditMode || rounds.length === 0);

  const circuitOptions = data.circuits
    .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.flag)} ${escapeHtml(c.grandPrix)} — ${escapeHtml(c.name)}</option>`)
    .join('');

  const editorHtml = showEditor
    ? `
      <form id="addRoundForm" class="calendar-editor-bar">
        <span class="section-kicker">ORGANIZAÇÃO DE PISTAS</span>
        <h3 style="margin:2px 0 10px;font-size:1rem">Adicionar pista ao calendário</h3>
        <div class="form-row cols-3">
          <div class="field-group">
            <label class="field-label" for="newRoundCircuitSelect">Circuito (Catálogo F1 25)</label>
            <select id="newRoundCircuitSelect" name="circuitId" class="select-control" required>
              ${circuitOptions}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="newRoundDateInput">Data da Etapa (Opcional)</label>
            <input id="newRoundDateInput" name="raceDate" type="date" class="input-control">
          </div>
          <button id="addRoundSubmitBtn" type="submit" class="btn btn-primary">+ Adicionar Etapa</button>
        </div>
      </form>
    `
    : '';

  const roundsHtml = rounds.length > 0
    ? `<div class="rounds-list">
        ${rounds.map((round, index) => {
          const st = formatRoundStatus(round.status);
          const hasConfirmedRace = round.result?.processingStatus === 'CONFIRMED';
          const hasQualifyingOnly = round.result?.processingStatus === 'QUALIFYING_RECORDED';

          return `
            <article class="round-card ${round.status === 'NEXT' ? 'round-next' : ''}">
              <div class="round-card-main">
                <div style="display:flex;gap:12px;align-items:flex-start;min-width:0">
                  <div class="round-num-box">
                    <small>ETAPA</small>
                    <strong>${String(round.roundNumber).padStart(2, '0')}</strong>
                  </div>
                  <div class="round-info">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px">
                      <span class="round-status-badge ${st.cls}">${st.label}</span>
                      <span style="font-size:0.76rem;color:var(--text-muted)">${escapeHtml(formatDateBr(round.raceDate))}</span>
                      ${hasQualifyingOnly ? `<span class="pole-badge">GRID REGISTRADO</span>` : ''}
                    </div>
                    <h3 class="round-gp-name">${escapeHtml(round.circuit?.flag || '🏁')} ${escapeHtml(round.circuit?.grandPrix || 'Etapa')}</h3>
                    <p class="round-track-name">${escapeHtml(round.circuit?.name || '')} · ${escapeHtml(round.circuit?.country || '')}</p>
                  </div>
                </div>
              </div>

              <div class="round-highlights">
                ${hasConfirmedRace ? `
                  <div class="round-winners-strip">
                    <span>🏆 1º: <strong>${escapeHtml(round.result.winnerDriver?.driverName || '—')}</strong></span>
                    ${round.result.poleDriver ? `<span>⚡ Pole: <strong>${escapeHtml(round.result.poleDriver.driverName)}</strong></span>` : ''}
                    ${round.result.fastestLapDriver ? `<span>⏱ VR: <strong>${escapeHtml(round.result.fastestLapDriver.driverName)}</strong></span>` : ''}
                  </div>
                  <button type="button" class="btn btn-sm btn-secondary" data-action="open-round-detail" data-round-id="${escapeHtml(round.id)}">
                    Ver Resultado Completo
                  </button>
                ` : `
                  <div class="round-winners-strip">
                    <span>Formato: Classificação (Qualifying) + Corrida Principal (Sem Sprint)</span>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap">
                    ${hasQualifyingOnly ? `<button type="button" class="btn btn-xs btn-outline" data-action="open-round-detail" data-round-id="${escapeHtml(round.id)}">Ver Grid de Largada</button>` : ''}
                    ${canEdit ? `<button type="button" class="btn btn-xs btn-primary" data-action="jump-submit-round" data-round-id="${escapeHtml(round.id)}">Registrar Resultado</button>` : ''}
                  </div>
                `}

                ${showEditor ? `
                  <div class="round-edit-controls" style="width:100%;padding-top:8px;border-top:1px dashed var(--line-subtle)">
                    <button type="button" class="btn btn-xs btn-outline" data-action="move-round" data-round-id="${escapeHtml(round.id)}" data-dir="-1" ${index === 0 ? 'disabled' : ''}>↑ Subir</button>
                    <button type="button" class="btn btn-xs btn-outline" data-action="move-round" data-round-id="${escapeHtml(round.id)}" data-dir="1" ${index === rounds.length - 1 ? 'disabled' : ''}>↓ Descer</button>
                    <input type="date" class="input-control" style="width:auto;padding:4px 8px;font-size:0.78rem" value="${escapeHtml(round.raceDate || '')}" data-action="change-round-date" data-round-id="${escapeHtml(round.id)}" aria-label="Alterar data da etapa ${round.roundNumber}">
                    <button type="button" class="btn btn-xs btn-danger" data-action="remove-round" data-round-id="${escapeHtml(round.id)}" ${hasConfirmedRace ? 'title="Remova o resultado oficial antes de excluir a etapa"' : ''}>Remover</button>
                  </div>
                ` : ''}
              </div>
            </article>
          `;
        }).join('')}
      </div>`
    : `
      <div class="empty-state">
        <h3>Calendário pronto para personalização</h3>
        <p>Nenhuma ordem fixa foi imposta. Selecione os circuitos acima para montar o calendário na sequência escolhida pela sua liga.</p>
      </div>
    `;

  container.innerHTML = `
    <div class="section-header">
      <div>
        <span class="section-kicker">FORMATO EXCLUSIVO QUALIFYING + CORRIDA PRINCIPAL</span>
        <h2 class="section-title">Calendário de Etapas (${rounds.length})</h2>
      </div>
      ${canEdit && rounds.length > 0 ? `
        <button id="toggleCalendarEditBtn" type="button" class="btn btn-sm ${uiState.calendarEditMode ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-calendar-edit">
          ${uiState.calendarEditMode ? 'Concluir Edição' : 'Editar Ordem / Pistas'}
        </button>
      ` : ''}
    </div>

    ${editorHtml}
    ${roundsHtml}
  `;
}

/* ==========================================================================
   3. TELA ESTATÍSTICAS INDIVIDUAIS (EXCLUSIVO PARA PARTICIPANTES HUMANOS)
   ========================================================================== */
function renderStatsView() {
  const container = document.getElementById('view-stats');
  const data = getActiveData();
  const participants = data.participants || [];

  if (participants.length === 0) {
    container.innerHTML = `
      <div class="section-header">
        <div>
          <span class="section-kicker">TELEMETRIA INDIVIDUAL</span>
          <h2 class="section-title">Estatísticas dos Participantes</h2>
        </div>
      </div>
      <div class="empty-state">
        <h3>Perfis exclusivos para participantes humanos</h3>
        <p>
          O banco de dados grava o grid completo de 20 carros, mas perfis estatísticos individuais são gerados exclusivamente para pilotos controlados por participantes humanos.
        </p>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary" data-action="open-league-modal">Cadastrar Participantes</button>
          ${!uiState.demoMode ? `<button type="button" class="btn btn-secondary" data-action="enable-demo">Ver Telemetria em Modo Demo</button>` : ''}
        </div>
      </div>
    `;
    return;
  }

  if (!uiState.selectedParticipantId || !participants.some((p) => p.id === uiState.selectedParticipantId)) {
    uiState.selectedParticipantId = participants[0].id;
  }

  // Recomputa dinamicamente a partir das etapas confirmadas para suportar filtro instantâneo por circuito
  const confirmedResults = [];
  const confirmedPositions = [];
  for (const r of data.rounds) {
    if (r.result?.processingStatus === 'CONFIRMED') {
      confirmedResults.push({
        id: r.result.id,
        championshipId: r.championshipId,
        roundId: r.id,
        date: r.result.date,
        processingStatus: 'CONFIRMED'
      });
      for (const p of r.result.positions) {
        confirmedPositions.push(p);
      }
    }
  }

  const profile = computeParticipantStatistics({
    participantId: uiState.selectedParticipantId,
    drivers: data.drivers,
    teams: data.teams,
    participants: data.participants,
    circuits: data.circuits,
    rounds: data.rounds,
    raceResults: confirmedResults,
    racePositions: confirmedPositions,
    circuitId: uiState.selectedCircuitFilterId || null
  });

  if (!profile) return;

  const activeScope = profile.selectedCircuit ? profile.selectedCircuit.stats : profile.overall;
  const activeHistory = profile.selectedCircuit ? profile.selectedCircuit.history : profile.chronologicalHistory;
  const teamColor = profile.driver.teamColor || '#E10600';

  const circuitIdsInCalendar = Array.from(new Set(data.rounds.map((r) => r.circuitId)));
  const orderedCircuitOptions = [
    ...circuitIdsInCalendar.map((id) => data.circuits.find((c) => c.id === id)).filter(Boolean),
    ...data.circuits.filter((c) => !circuitIdsInCalendar.includes(c.id))
  ];

  container.innerHTML = `
    <div class="section-header">
      <div>
        <span class="section-kicker">TELEMETRIA DERIVADA DO BANCO (APENAS HUMANOS)</span>
        <h2 class="section-title">Estatísticas Individuais</h2>
      </div>
      <div style="min-width:240px">
        <select id="statsCircuitFilterSelect" class="select-control" aria-label="Filtrar estatísticas por circuito">
          <option value="" ${!uiState.selectedCircuitFilterId ? 'selected' : ''}>🏁 Campeonato Inteiro (Todas as pistas)</option>
          ${orderedCircuitOptions.map((c) => `
            <option value="${escapeHtml(c.id)}" ${uiState.selectedCircuitFilterId === c.id ? 'selected' : ''}>
              ${escapeHtml(c.flag)} ${escapeHtml(c.grandPrix)} — ${escapeHtml(c.name)}
            </option>
          `).join('')}
        </select>
      </div>
    </div>

    <!-- Seletor de Participantes Humanos -->
    <div class="participant-pills" role="tablist" aria-label="Selecionar participante humano">
      ${participants.map((p) => {
        const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
        const isSelected = p.id === uiState.selectedParticipantId;
        return `
          <button
            type="button"
            class="participant-pill-btn ${isSelected ? 'active' : ''}"
            data-action="select-stats-participant"
            data-participant-id="${escapeHtml(p.id)}"
          >
            <span style="width:4px;height:28px;border-radius:3px;background:${escapeHtml(d?.teamColor || '#888')}"></span>
            <div>
              <div style="font-weight:800;font-size:0.88rem">👤 ${escapeHtml(p.name)}</div>
              <div style="font-size:0.74rem;color:var(--text-secondary)">${escapeHtml(d?.flag || '')} ${escapeHtml(d?.name || p.driverId)}</div>
            </div>
          </button>
        `;
      }).join('')}
    </div>

    <!-- Cabeçalho do Perfil Selecionado -->
    <div class="card" style="margin-bottom:14px;border-left:4px solid ${escapeHtml(teamColor)}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
        <div>
          <span class="participant-tag">👤 PARTICIPANTE: ${escapeHtml(profile.participant.name)}</span>
          <h3 style="margin:6px 0 2px;font-size:1.28rem;font-weight:900">
            ${escapeHtml(profile.driver.flag)} ${escapeHtml(profile.driver.name)}
            <span class="tabular" style="color:var(--text-muted);font-size:0.95rem">#${profile.driver.carNumber}</span>
          </h3>
          <div class="team-inline" style="--team-color:${escapeHtml(teamColor)}">
            <span class="team-dot"></span>
            <span>${escapeHtml(profile.driver.teamName)}</span>
          </div>
        </div>
        <div style="text-align:right">
          <span class="meta-label">ESCOPO SELECIONADO</span>
          <strong style="font-size:0.96rem">
            ${profile.selectedCircuit
              ? `${escapeHtml(profile.selectedCircuit.flag)} ${escapeHtml(profile.selectedCircuit.grandPrix)}`
              : 'Temporada Completa'}
          </strong>
        </div>
      </div>
    </div>

    <!-- Grade de KPIs Obrigatórios -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="kpi-label">Pontos Acumulados</span>
        <span class="kpi-value">${activeScope.totalPoints}</span>
        <span class="kpi-note">${activeScope.racesDisputed} corrida(s) disputada(s)</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Vitórias</span>
        <span class="kpi-value">${activeScope.wins}</span>
        <span class="kpi-note">${activeScope.winPercentage}% de aproveitamento</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Pódios (Top 3)</span>
        <span class="kpi-value">${activeScope.podiums}</span>
        <span class="kpi-note">${activeScope.podiumPercentage}% das corridas</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Pole Positions</span>
        <span class="kpi-value">${activeScope.polePositions}</span>
        <span class="kpi-note">1º no Qualifying</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Posição Média</span>
        <span class="kpi-value">${activeScope.averageFinishPosition !== null ? `P${activeScope.averageFinishPosition}` : '—'}</span>
        <span class="kpi-note">Apenas corridas FINISHED (${activeScope.racesFinished})</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Melhor / Pior</span>
        <span class="kpi-value">
          ${activeScope.bestFinish !== null ? `P${activeScope.bestFinish}` : '—'}
          <span style="color:var(--text-muted);font-weight:500"> / </span>
          ${activeScope.worstFinish !== null ? `P${activeScope.worstFinish}` : '—'}
        </span>
        <span class="kpi-note">Entre chegadas concluídas</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Voltas Mais Rápidas</span>
        <span class="kpi-value">${activeScope.fastestLaps}</span>
        <span class="kpi-note">Inclui fora do Top 10 (exceto DSQ)</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Abandonos / DSQ</span>
        <span class="kpi-value">${activeScope.dnfDsqCount}</span>
        <span class="kpi-note">${activeScope.dnfCount} DNF · ${activeScope.dsqCount} DSQ${activeScope.dnsCount ? ` · ${activeScope.dnsCount} DNS` : ''}</span>
      </div>
    </div>

    <!-- Gráfico 1: Distribuição de Posições (1º ao 20º) -->
    <div class="card">
      <div class="section-header" style="margin-bottom:8px">
        <div>
          <span class="section-kicker">DISTRIBUIÇÃO DE CHEGADAS (FINISHED)</span>
          <h3 style="margin:2px 0 0;font-size:1.04rem">Quantidade de vezes em cada posição (P1–P20)</h3>
        </div>
      </div>
      <div class="telemetry-chart-wrap">
        ${renderPositionDistributionSvg(activeScope.positionCounts, teamColor)}
      </div>
    </div>

    <!-- Gráfico 2: Evolução de Desempenho por Etapa -->
    <div class="card">
      <div class="section-header" style="margin-bottom:8px">
        <div>
          <span class="section-kicker">CURVA DE TELEMETRIA</span>
          <h3 style="margin:2px 0 0;font-size:1.04rem">Evolução de Desempenho</h3>
        </div>
        <div class="segmented-control">
          <button type="button" class="seg-btn ${uiState.evolutionChartMode === 'points' ? 'active' : ''}" data-action="set-evolution-mode" data-mode="points">Pontos Acumulados</button>
          <button type="button" class="seg-btn ${uiState.evolutionChartMode === 'position' ? 'active' : ''}" data-action="set-evolution-mode" data-mode="position">Posição de Chegada</button>
        </div>
      </div>
      <div class="telemetry-chart-wrap">
        ${renderPerformanceEvolutionSvg(
          profile.selectedCircuit
            ? activeHistory.map((h) => ({
                roundNumber: h.roundNumber,
                label: `E${h.roundNumber}`,
                finishPosition: h.status === 'FINISHED' ? h.finishPosition : null,
                status: h.status,
                cumulativePoints: h.totalPoints
              }))
            : profile.evolutionSeries,
          uiState.evolutionChartMode,
          teamColor
        )}
      </div>
    </div>

    <!-- Lista Cronológica de Corridas do Piloto -->
    <div class="card">
      <span class="section-kicker">REGISTRO CRONOLÓGICO</span>
      <h3 style="margin:2px 0 10px;font-size:1.04rem">
        ${profile.selectedCircuit ? `Histórico em ${escapeHtml(profile.selectedCircuit.circuitName)}` : 'Histórico de Corridas no Campeonato'}
      </h3>
      ${activeHistory.length > 0 ? `
        <div>
          ${activeHistory.map((item) => `
            <div class="history-row">
              <div class="round-num-box" style="width:40px;height:40px">
                <small>ETP</small>
                <strong>${item.roundNumber}</strong>
              </div>
              <div style="min-width:0">
                <div style="font-weight:800;font-size:0.92rem">
                  ${escapeHtml(item.flag)} ${escapeHtml(item.grandPrix)}
                  ${item.qualifyingPosition === 1 ? `<span class="pole-badge" style="margin-left:4px">POLE</span>` : ''}
                  ${item.fastestLap ? `<span class="fl-badge" style="margin-left:4px">⏱ VR${item.fastestLapPoints ? ' +1' : ''}</span>` : ''}
                </div>
                <div style="font-size:0.77rem;color:var(--text-secondary)">
                  Largada: <strong>${item.qualifyingPosition ? `P${item.qualifyingPosition}` : '—'}</strong>
                  · Chegada: <strong>${item.status === 'FINISHED' ? `P${item.finishPosition}` : item.status}</strong>
                  ${item.positionsDelta !== null && item.positionsDelta !== 0
                    ? ` (<span class="${item.positionsDelta > 0 ? 'delta-up' : 'delta-down'}">${item.positionsDelta > 0 ? `▲ +${item.positionsDelta}` : `▼ ${item.positionsDelta}`}</span>)`
                    : ''}
                </div>
              </div>
              <div style="text-align:right">
                <span class="status-chip st-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
                <div class="tabular" style="font-weight:800;font-size:0.95rem;margin-top:2px">+${item.totalPoints} pts</div>
              </div>
            </div>
          `).join('')}
        </div>
      ` : `
        <p style="margin:0;color:var(--text-muted);font-size:0.86rem">
          Nenhuma corrida registrada para este participante ${profile.selectedCircuit ? 'neste circuito' : 'até o momento'}.
        </p>
      `}
    </div>
  `;
}

/* ==========================================================================
   4. TELA ENVIAR RESULTADO (UPLOAD DE ATÉ 2 FOTOS + CONFERÊNCIA OFICIAL)
   ========================================================================== */
function renderSubmitView() {
  const container = document.getElementById('view-submit');
  const data = getActiveData();
  syncManualRowsWithRound(false);

  const rounds = data.rounds || [];
  const driversMap = Object.fromEntries(data.drivers.map((d) => [d.id, d]));

  if (rounds.length === 0) {
    container.innerHTML = `
      <div class="section-header">
        <div>
          <span class="section-kicker">ENVIO E CONFERÊNCIA DE RESULTADOS</span>
          <h2 class="section-title">Enviar Resultado da Etapa</h2>
        </div>
      </div>
      <div class="empty-state">
        <h3>Cadastre uma etapa no Calendário primeiro</h3>
        <p>Adicione pelo menos um circuito ao calendário do campeonato para vincular o envio de imagens ou o registro oficial da corrida.</p>
        <button type="button" class="btn btn-primary" data-action="switch-tab" data-tab="calendar">Ir para Calendário</button>
      </div>
    `;
    return;
  }

  const selectedCount = uiState.visionPhotos.filter(Boolean).length;

  const slotsHtml = [0, 1].map((slotIdx) => {
    const photo = uiState.visionPhotos[slotIdx];
    const slotTitle = slotIdx === 0
      ? 'Imagem 1 · Parte Superior do Grid (ex.: 1º ao 10º)'
      : 'Imagem 2 · Parte Inferior do Grid (Opcional · ex.: 11º ao 20º)';

    return `
      <div class="upload-slot-card ${photo ? 'has-image' : ''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <strong style="font-size:0.86rem">${slotTitle}</strong>
          <span class="season-tag">${photo ? `${(photo.sizeBytes / 1024).toFixed(0)} KB` : `SLOT ${slotIdx + 1}/${MAX_VISION_IMAGES}`}</span>
        </div>

        ${photo ? `
          <div class="upload-preview-frame">
            <img src="${escapeHtml(photo.url)}" alt="Pré-visualização da captura ${slotIdx + 1}">
          </div>
          <div style="font-size:0.76rem;color:var(--text-secondary);display:flex;justify-content:space-between">
            <span>${escapeHtml(photo.name)}</span>
            <span class="tabular">${photo.width && photo.height ? `${photo.width}×${photo.height}px` : photo.mimeType}</span>
          </div>
          <div class="upload-actions-row">
            <label class="btn btn-xs btn-secondary" for="galleryInput-${slotIdx}">Substituir (Galeria)</label>
            <label class="btn btn-xs btn-secondary" for="cameraInput-${slotIdx}">Nova Foto (Câmera)</label>
            <button type="button" class="btn btn-xs btn-danger" data-action="remove-vision-photo" data-slot="${slotIdx}">Remover</button>
          </div>
        ` : `
          <div class="upload-preview-frame" style="flex-direction:column;gap:6px;padding:14px;text-align:center">
            <span style="font-size:1.5rem">📸</span>
            <span style="font-size:0.8rem;color:var(--text-muted)">Selecione captura da tela de resultados do F1 25</span>
          </div>
          <div class="upload-actions-row">
            <label class="btn btn-sm btn-secondary" style="flex:1" for="galleryInput-${slotIdx}">Escolher da Galeria</label>
            <label class="btn btn-sm btn-outline" style="flex:1" for="cameraInput-${slotIdx}">Usar Câmera</label>
          </div>
        `}

        <input id="galleryInput-${slotIdx}" type="file" accept="image/*" class="hidden" data-vision-slot="${slotIdx}">
        <input id="cameraInput-${slotIdx}" type="file" accept="image/*" capture="environment" class="hidden" data-vision-slot="${slotIdx}">
      </div>
    `;
  }).join('');

  const manualGridHtml = uiState.manualEditorOpen
    ? `
      <form id="manualResultForm" style="margin-top:14px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div class="segmented-control">
            <button type="button" class="seg-btn ${uiState.manualSessionMode === 'FULL' ? 'active' : ''}" data-action="set-manual-mode" data-mode="FULL">
              Classificação + Corrida Oficial
            </button>
            <button type="button" class="seg-btn ${uiState.manualSessionMode === 'QUALIFYING_ONLY' ? 'active' : ''}" data-action="set-manual-mode" data-mode="QUALIFYING_ONLY">
              Apenas Grid de Largada (Qualifying)
            </button>
          </div>
          <span style="font-size:0.78rem;color:var(--text-muted)">Pontuação recalculada automaticamente pelo módulo central</span>
        </div>

        <div class="manual-grid-list">
          ${uiState.manualRows.map((row, idx) => {
            const posNumber = idx + 1;
            const previewCalc = uiState.manualSessionMode === 'FULL'
              ? calculateDriverRacePoints({
                  qualifyingPosition: row.qualifyingPosition || null,
                  finishPosition: posNumber,
                  status: row.status,
                  fastestLap: row.fastestLap
                })
              : { totalPoints: 0, fastestLapPoints: 0 };

            const selectedDriver = driversMap[row.driverId];

            return `
              <div class="manual-grid-row" style="border-left:3px solid ${escapeHtml(selectedDriver?.teamColor || '#666')}">
                <div class="pos-badge ${posNumber <= 3 ? `pos-${posNumber}` : ''}">${posNumber}º</div>
                <select class="select-control" style="padding:7px 9px;font-size:0.84rem" data-manual-field="driverId" data-row-idx="${idx}" aria-label="Piloto na posição ${posNumber}">
                  ${data.drivers.map((d) => `
                    <option value="${escapeHtml(d.id)}" ${d.id === row.driverId ? 'selected' : ''}>
                      ${escapeHtml(d.flag)} ${escapeHtml(d.name)} (${escapeHtml(d.teamName)})
                    </option>
                  `).join('')}
                </select>

                <div class="manual-row-controls">
                  ${uiState.manualSessionMode === 'FULL' ? `
                    <input
                      type="number"
                      min="1"
                      max="20"
                      placeholder="Largada (1-20)"
                      value="${escapeHtml(row.qualifyingPosition)}"
                      class="input-control tabular"
                      style="padding:7px 8px;font-size:0.82rem"
                      data-manual-field="qualifyingPosition"
                      data-row-idx="${idx}"
                      aria-label="Posição de largada do ${posNumber}º colocado"
                    >
                    <select class="select-control" style="padding:7px 8px;font-size:0.82rem" data-manual-field="status" data-row-idx="${idx}" aria-label="Status de chegada do ${posNumber}º colocado">
                      ${RACE_STATUSES.map((st) => `<option value="${st}" ${row.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                    </select>
                    <label style="display:inline-flex;align-items:center;gap:4px;font-size:0.76rem;cursor:pointer" title="Volta mais rápida da corrida">
                      <input type="checkbox" ${row.fastestLap ? 'checked' : ''} ${row.status === 'DSQ' ? 'disabled' : ''} data-manual-field="fastestLap" data-row-idx="${idx}">
                      <span>⏱ VR</span>
                    </label>
                    <div class="tabular" style="text-align:right;font-weight:800;font-size:0.86rem">
                      ${previewCalc.totalPoints} pts
                    </div>
                  ` : `
                    <span style="grid-column:1/-1;font-size:0.76rem;color:var(--text-muted)">
                      ${posNumber === 1 ? '⚡ POLE POSITION (0 pts)' : `${posNumber}ª posição no grid de largada`}
                    </span>
                  `}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div style="margin-top:14px;display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap">
          <button type="submit" class="btn btn-primary" ${uiState.demoMode ? 'disabled title="Desative o Modo Demo para gravar no banco oficial"' : ''}>
            Confirmar e Salvar Resultado Oficial
          </button>
        </div>
      </form>
    `
    : '';

  container.innerHTML = `
    <div class="section-header">
      <div>
        <span class="section-kicker">CAPTURA DE TELA &amp; CONFERÊNCIA</span>
        <h2 class="section-title">Enviar Resultado da Etapa</h2>
      </div>
    </div>

    <!-- Seleção de Etapa e Tipo de Sessão -->
    <div class="card">
      <div class="form-row cols-3">
        <div class="field-group">
          <label class="field-label" for="submitRoundSelect">Etapa / Circuito do Campeonato</label>
          <select id="submitRoundSelect" class="select-control">
            ${rounds.map((r) => `
              <option value="${escapeHtml(r.id)}" ${r.id === uiState.submitRoundId ? 'selected' : ''}>
                Etapa ${r.roundNumber} — ${escapeHtml(r.circuit?.flag || '🏁')} ${escapeHtml(r.circuit?.grandPrix || 'Etapa')} (${formatRoundStatus(r.status).label})
              </option>
            `).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="submitScopeSelect">Sessão Capturada</label>
          <select id="submitScopeSelect" class="select-control">
            ${VISION_CAPTURE_SCOPES.map((sc) => `
              <option value="${escapeHtml(sc.id)}" ${sc.id === uiState.submitCaptureScope ? 'selected' : ''}>
                ${escapeHtml(sc.label)}
              </option>
            `).join('')}
          </select>
        </div>
        <div class="field-group">
          <span class="field-label">Fotos Selecionadas</span>
          <div class="input-control tabular" style="text-align:center;font-weight:800">
            ${selectedCount} / ${MAX_VISION_IMAGES}
          </div>
        </div>
      </div>

      <!-- Slots para até 2 fotografias -->
      <div class="upload-slots-grid">
        ${slotsHtml}
      </div>

      <div class="pipeline-box">
        <strong style="color:var(--text-primary)">Arquitetura de Leitura por IA (Preparada para Gemini Vision — Etapa 2)</strong>
        <p style="margin:4px 0 0">
          Nesta 1ª etapa do projeto, a interface de captura/pré-visualização, a deduplicação entre 2 imagens (ex.: piloto repetido na divisão do grid) e o descarte imediato em memória (zero imagens no SQLite) já estão estruturados, sem simular leitura falsa de IA.
        </p>
        <ol>
          ${VISION_PIPELINE_STEPS.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}
        </ol>
      </div>

      ${uiState.visionFeedback ? `
        <div class="card" style="margin-top:12px;background:var(--surface-2);border-color:rgba(0,210,190,0.35)">
          <strong style="color:var(--teal-fl);font-size:0.86rem">✓ ${escapeHtml(uiState.visionFeedback.title)}</strong>
          <p style="margin:4px 0 0;font-size:0.82rem;color:var(--text-secondary)">${escapeHtml(uiState.visionFeedback.message)}</p>
        </div>
      ` : ''}

      <div style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <span style="font-size:0.78rem;color:var(--text-muted)">Formatos aceitos: JPG, PNG, WEBP, HEIC (até 10 MB por foto).</span>
        <button id="validateVisionContractBtn" type="button" class="btn btn-primary" ${selectedCount === 0 ? 'disabled' : ''}>
          Validar Capturas para Pipeline Gemini Vision
        </button>
      </div>
    </div>

    <!-- Lançamento / Conferência Oficial Direta no Banco SQLite -->
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <span class="section-kicker">GRAVAÇÃO TRANSACIONAL NO BANCO OFICIAL</span>
          <h3 style="margin:2px 0 0;font-size:1.05rem">Conferência e Registro Oficial da Etapa (20 Pilotos)</h3>
          <p style="margin:3px 0 0;font-size:0.82rem;color:var(--text-secondary)">
            Registre ou edite manualmente o resultado oficial da etapa selecionada com cálculo imediato de pontos, volta mais rápida e atualização em tempo real.
          </p>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" data-action="toggle-manual-editor">
          ${uiState.manualEditorOpen ? 'Recolher Grade' : 'Abrir Grade de Conferência'}
        </button>
      </div>
      ${manualGridHtml}
    </div>
  `;
}

/* ==========================================================================
   MODAL 1: DETALHES DE ETAPA CONCLUÍDA (CORRIDA & QUALIFYING)
   ========================================================================== */
function renderRoundDetailModal() {
  const backdrop = document.getElementById('roundModalBackdrop');
  if (!uiState.roundDetailModalId) {
    backdrop.classList.add('hidden');
    return;
  }

  const data = getActiveData();
  const round = data.rounds.find((r) => r.id === uiState.roundDetailModalId);
  if (!round || !round.result) {
    uiState.roundDetailModalId = null;
    backdrop.classList.add('hidden');
    return;
  }

  backdrop.classList.remove('hidden');
  document.getElementById('roundModalKicker').textContent =
    `ETAPA ${round.roundNumber} · ${formatDateBr(round.raceDate).toUpperCase()}`;
  document.getElementById('roundModalTitle').textContent =
    `${round.circuit?.flag || '🏁'} ${round.circuit?.grandPrix || 'Etapa'}`;

  const isQualOnly = round.result.processingStatus === 'QUALIFYING_RECORDED';
  const activeModalTab = isQualOnly ? 'QUALIFYING' : uiState.roundDetailTab;
  const positions = round.result.positions || [];

  const qualifyingOrdered = [...positions]
    .filter((p) => p.qualifyingPosition !== null)
    .sort((a, b) => a.qualifyingPosition - b.qualifyingPosition);

  const raceOrdered = [...positions].sort((a, b) => a.finishPosition - b.finishPosition);

  const body = document.getElementById('roundModalBody');
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
      <div style="font-size:0.84rem;color:var(--text-secondary)">
        ${escapeHtml(round.circuit?.name || '')} · ${escapeHtml(round.circuit?.country || '')}
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <div class="segmented-control">
          ${!isQualOnly ? `
            <button type="button" class="seg-btn ${activeModalTab === 'RACE' ? 'active' : ''}" data-action="set-round-modal-tab" data-rtab="RACE">
              Corrida Principal
            </button>
          ` : ''}
          <button type="button" class="seg-btn ${activeModalTab === 'QUALIFYING' ? 'active' : ''}" data-action="set-round-modal-tab" data-rtab="QUALIFYING">
            Grid / Qualifying (${qualifyingOrdered.length})
          </button>
        </div>
        ${!uiState.demoMode ? `
          <button type="button" class="btn btn-xs btn-outline" data-action="edit-round-result" data-round-id="${escapeHtml(round.id)}">
            Editar Resultado
          </button>
        ` : ''}
      </div>
    </div>

    ${round.result.poleDriver || round.result.winnerDriver || round.result.fastestLapDriver ? `
      <div class="champ-meta-strip" style="margin-bottom:14px">
        ${round.result.winnerDriver ? `
          <div class="meta-tile accent-red">
            <span class="meta-label">Vencedor</span>
            <span class="meta-value" style="font-size:0.95rem">${escapeHtml(round.result.winnerDriver.flag)} ${escapeHtml(round.result.winnerDriver.driverName)}</span>
          </div>
        ` : ''}
        ${round.result.poleDriver ? `
          <div class="meta-tile">
            <span class="meta-label">Pole Position</span>
            <span class="meta-value" style="font-size:0.95rem">${escapeHtml(round.result.poleDriver.flag)} ${escapeHtml(round.result.poleDriver.driverName)}</span>
          </div>
        ` : ''}
        ${round.result.fastestLapDriver ? `
          <div class="meta-tile">
            <span class="meta-label">Volta Mais Rápida</span>
            <span class="meta-value" style="font-size:0.95rem">
              ${escapeHtml(round.result.fastestLapDriver.flag)} ${escapeHtml(round.result.fastestLapDriver.driverName)}
              ${round.result.fastestLapDriver.fastestLapPoints ? ' (+1 pt)' : ' (0 pt extra)'}
            </span>
          </div>
        ` : ''}
      </div>
    ` : ''}

    ${activeModalTab === 'RACE' ? `
      <div class="standings-card">
        <div class="standings-header-row" style="grid-template-columns:38px minmax(0,1fr) 58px 66px 64px">
          <div style="text-align:center">POS</div>
          <div>PILOTO</div>
          <div style="text-align:right">GRID</div>
          <div style="text-align:center">STATUS</div>
          <div style="text-align:right">PTS</div>
        </div>
        ${raceOrdered.map((p) => {
          const delta =
            p.status === 'FINISHED' && p.qualifyingPosition !== null
              ? p.qualifyingPosition - p.finishPosition
              : null;
          return `
            <div class="standings-row ${p.isParticipant ? 'is-human' : ''}" style="grid-template-columns:38px minmax(0,1fr) 58px 66px 64px;--team-color:${escapeHtml(p.teamColor)}">
              <div class="st-pos ${p.finishPosition <= 3 && p.status === 'FINISHED' ? `top-${p.finishPosition}` : ''}">${p.finishPosition}</div>
              <div class="st-driver-cell">
                <span class="st-team-stripe"></span>
                <div class="st-driver-info">
                  <div class="st-driver-line">
                    <span>${escapeHtml(p.flag)}</span>
                    <span class="st-driver-name">${escapeHtml(p.driverName)}</span>
                    ${p.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(p.participantName)}</span>` : ''}
                    ${p.qualifyingPosition === 1 ? `<span class="pole-badge">POLE</span>` : ''}
                    ${p.fastestLap ? `<span class="fl-badge">⏱ VR${p.fastestLapPoints ? ' +1' : ''}</span>` : ''}
                  </div>
                  <div class="st-subline">${escapeHtml(p.teamName)}</div>
                </div>
              </div>
              <div class="st-num">
                ${p.qualifyingPosition ? `P${p.qualifyingPosition}` : '—'}
                ${delta !== null && delta !== 0 ? `<div class="${delta > 0 ? 'delta-up' : 'delta-down'}">${delta > 0 ? `+${delta}` : delta}</div>` : ''}
              </div>
              <div style="text-align:center">
                <span class="status-chip st-${escapeHtml(p.status)}">${escapeHtml(p.status === 'FINISHED' ? 'OK' : p.status)}</span>
              </div>
              <div style="text-align:right">
                <span class="st-pts-pill">+${p.totalPoints}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : `
      <div class="standings-card">
        <div class="standings-header-row" style="grid-template-columns:44px minmax(0,1fr) 90px">
          <div style="text-align:center">GRID</div>
          <div>PILOTO / EQUIPE</div>
          <div style="text-align:right">DESTAQUE</div>
        </div>
        ${qualifyingOrdered.length > 0 ? qualifyingOrdered.map((p) => `
          <div class="standings-row ${p.isParticipant ? 'is-human' : ''}" style="grid-template-columns:44px minmax(0,1fr) 90px;--team-color:${escapeHtml(p.teamColor)}">
            <div class="st-pos ${p.qualifyingPosition === 1 ? 'top-1' : ''}">P${p.qualifyingPosition}</div>
            <div class="st-driver-cell">
              <span class="st-team-stripe"></span>
              <div class="st-driver-info">
                <div class="st-driver-line">
                  <span>${escapeHtml(p.flag)}</span>
                  <span class="st-driver-name">${escapeHtml(p.driverName)}</span>
                  ${p.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(p.participantName)}</span>` : ''}
                </div>
                <div class="st-subline">${escapeHtml(p.teamName)}</div>
              </div>
            </div>
            <div style="text-align:right">
              ${p.qualifyingPosition === 1 ? `<span class="pole-badge">POLE POSITION</span>` : '<span style="font-size:0.75rem;color:var(--text-muted)">0 pts</span>'}
            </div>
          </div>
        `).join('') : `
          <div class="empty-state" style="border:0">
            <p>O grid de classificação não foi informado separadamente para esta etapa.</p>
          </div>
        `}
      </div>
    `}
  `;
}

/* ==========================================================================
   MODAL 2: GESTÃO DO CAMPEONATO, PARTICIPANTES HUMANOS E SERVIDOR
   ========================================================================== */
function renderLeagueModal() {
  const backdrop = document.getElementById('leagueModalBackdrop');
  if (!uiState.leagueModalOpen) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  const data = getActiveData();
  const champ = data.activeChampionship;
  const occupiedDrivers = new Map(data.participants.map((p) => [p.driverId, p]));

  const body = document.getElementById('leagueModalBody');
  body.innerHTML = `
    ${uiState.demoMode ? `
      <div class="pipeline-box" style="margin-bottom:14px;border-left-color:var(--amber)">
        <strong style="color:var(--amber)">Modo Demonstração Ativo</strong>
        <p style="margin:3px 0 8px">Desative o Modo Demo para cadastrar participantes e gerenciar o campeonato oficial no banco compartilhado.</p>
        <button type="button" class="btn btn-xs btn-secondary" data-action="disable-demo">Voltar ao Campeonato Oficial</button>
      </div>
    ` : ''}

    <!-- Vínculo de Participantes Humanos aos 20 Pilotos de 2025 -->
    <div class="card">
      <span class="section-kicker">GRID TEMPORADA 2025</span>
      <h3 style="margin:2px 0 8px;font-size:1.02rem">Participantes Humanos (${data.participants.length}/20)</h3>

      ${!uiState.demoMode ? `
        <form id="addParticipantForm" class="form-row cols-3" style="margin-bottom:14px">
          <div class="field-group">
            <label class="field-label" for="participantNameInput">Nome do Participante</label>
            <input id="participantNameInput" name="name" maxlength="40" placeholder="Ex.: Lucas" class="input-control" required>
          </div>
          <div class="field-group">
            <label class="field-label" for="participantDriverSelect">Piloto Associado (2025)</label>
            <select id="participantDriverSelect" name="driverId" class="select-control" required>
              ${data.drivers.map((d) => {
                const holder = occupiedDrivers.get(d.id);
                return `
                  <option value="${escapeHtml(d.id)}" ${holder ? 'disabled' : ''}>
                    ${escapeHtml(d.flag)} ${escapeHtml(d.name)} — ${escapeHtml(d.teamName)}${holder ? ` (Ocupado: ${holder.name})` : ''}
                  </option>
                `;
              }).join('')}
            </select>
          </div>
          <button type="submit" class="btn btn-primary">Vincular</button>
        </form>
      ` : ''}

      ${data.participants.length > 0 ? `
        <div style="display:flex;flex-direction:column;gap:8px">
          ${data.participants.map((p) => {
            const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;background:var(--surface-2);border-radius:var(--radius-sm);border-left:3px solid ${escapeHtml(d?.teamColor || '#888')}">
                <div>
                  <strong style="font-size:0.9rem">👤 ${escapeHtml(p.name)}</strong>
                  <div style="font-size:0.78rem;color:var(--text-secondary)">
                    ${escapeHtml(d?.flag || '')} ${escapeHtml(d?.name || p.driverId)} · ${escapeHtml(d?.teamName || '')}
                  </div>
                </div>
                ${!uiState.demoMode ? `
                  <button type="button" class="btn btn-xs btn-danger" data-action="remove-participant" data-participant-id="${escapeHtml(p.id)}">
                    Liberar Vaga
                  </button>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      ` : `
        <p style="margin:0;font-size:0.83rem;color:var(--text-muted)">Nenhum participante cadastrado ainda neste campeonato.</p>
      `}
    </div>

    <!-- Dados do Campeonato e Alternância / Novo Campeonato -->
    ${!uiState.demoMode ? `
      <div class="card">
        <span class="section-kicker">GESTÃO DO CAMPEONATO</span>
        <h3 style="margin:2px 0 10px;font-size:1.02rem">Identificação e Status</h3>

        ${data.championships.length > 1 ? `
          <div class="field-group" style="margin-bottom:12px">
            <label class="field-label" for="switchChampionshipSelect">Campeonato Ativo</label>
            <select id="switchChampionshipSelect" class="select-control">
              ${data.championships.map((c) => `
                <option value="${escapeHtml(c.id)}" ${c.id === champ?.id ? 'selected' : ''}>
                  ${escapeHtml(c.name)} (${c.season} · ${formatChampStatus(c.status)})
                </option>
              `).join('')}
            </select>
          </div>
        ` : ''}

        <form id="updateChampionshipForm" class="form-row cols-3" style="margin-bottom:14px">
          <div class="field-group">
            <label class="field-label" for="champNameInput">Nome do Campeonato</label>
            <input id="champNameInput" name="name" maxlength="64" value="${escapeHtml(champ?.name || 'Campeonato F1 25')}" class="input-control" required>
          </div>
          <div class="field-group">
            <label class="field-label" for="champStatusSelect">Status</label>
            <select id="champStatusSelect" name="status" class="select-control">
              <option value="ACTIVE" ${champ?.status === 'ACTIVE' ? 'selected' : ''}>Em andamento</option>
              <option value="PLANNED" ${champ?.status === 'PLANNED' ? 'selected' : ''}>Planejado</option>
              <option value="FINISHED" ${champ?.status === 'FINISHED' ? 'selected' : ''}>Encerrado</option>
            </select>
          </div>
          <button type="submit" class="btn btn-secondary">Salvar</button>
        </form>

        <details>
          <summary style="font-size:0.84rem;font-weight:700;color:var(--text-secondary);cursor:pointer">+ Criar novo campeonato</summary>
          <form id="createChampionshipForm" class="form-row cols-3" style="margin-top:10px">
            <div class="field-group">
              <label class="field-label" for="newChampNameInput">Nome</label>
              <input id="newChampNameInput" name="name" maxlength="64" placeholder="Ex.: Liga F1 25 — 2º Semestre" class="input-control" required>
            </div>
            <div class="field-group">
              <label class="field-label" for="newChampSeasonInput">Temporada</label>
              <input id="newChampSeasonInput" name="season" type="number" min="2020" max="2035" value="2025" class="input-control" required>
            </div>
            <button type="submit" class="btn btn-primary">Criar</button>
          </form>
        </details>
      </div>
    ` : ''}

    <!-- Conexão em Tempo Real (Cloudflare Worker / Identificação Local) -->
    <div class="card">
      <span class="section-kicker">SINCRONIZAÇÃO CLOUDFLARE WORKERS + WEBSOCKET</span>
      <h3 style="margin:2px 0 8px;font-size:1.02rem">Conexão e Identificação</h3>
      <form id="connectionConfigForm" class="form-row">
        <div class="field-group">
          <label class="field-label" for="actorLabelInput">Seu apelido nos registros (preparação p/ autenticação futura)</label>
          <input id="actorLabelInput" name="actorLabel" maxlength="40" value="${escapeHtml(getClientActorLabel())}" placeholder="Ex.: Lucas" class="input-control">
        </div>
        <div class="field-group">
          <label class="field-label" for="serverUrlOverrideInput">URL do Servidor Cloudflare Worker (opcional na Web / necessário no APK)</label>
          <input id="serverUrlOverrideInput" name="serverUrl" type="url" value="${escapeHtml(getServerBaseUrl())}" placeholder="https://f125-championship.seu-usuario.workers.dev" class="input-control">
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="submit" class="btn btn-sm btn-secondary">Salvar e Reconectar</button>
        </div>
      </form>
    </div>
  `;
}

function renderActiveTab() {
  renderHeader();

  const tabs = ['home', 'calendar', 'stats', 'submit'];
  for (const tab of tabs) {
    const viewEl = document.getElementById(`view-${tab}`);
    const navEl = document.getElementById(`navBtn-${tab}`);
    const isActive = uiState.activeTab === tab;
    viewEl.classList.toggle('hidden', !isActive);
    viewEl.classList.toggle('active', isActive);
    navEl.classList.toggle('active', isActive);
    if (isActive) navEl.setAttribute('aria-current', 'page');
    else navEl.removeAttribute('aria-current');
  }

  if (uiState.activeTab === 'home') renderHomeView();
  else if (uiState.activeTab === 'calendar') renderCalendarView();
  else if (uiState.activeTab === 'stats') renderStatsView();
  else if (uiState.activeTab === 'submit') renderSubmitView();

  renderRoundDetailModal();
  renderLeagueModal();
}

function switchTab(tabName) {
  if (!['home', 'calendar', 'stats', 'submit'].includes(tabName)) return;
  uiState.activeTab = tabName;
  renderActiveTab();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function handleVisionFileSelected(slotIdx, file) {
  if (!file) return;
  const previous = uiState.visionPhotos[slotIdx];
  if (previous?.url) {
    URL.revokeObjectURL(previous.url);
  }
  const objectUrl = URL.createObjectURL(file);

  const dims = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = objectUrl;
  });

  uiState.visionPhotos[slotIdx] = {
    file,
    url: objectUrl,
    name: file.name || `captura-${slotIdx + 1}.jpg`,
    mimeType: file.type || 'image/jpeg',
    sizeBytes: file.size || 0,
    width: dims.width,
    height: dims.height
  };
  uiState.visionFeedback = null;
  renderActiveTab();
}

function clearVisionPhoto(slotIdx) {
  const prev = uiState.visionPhotos[slotIdx];
  if (prev?.url) {
    URL.revokeObjectURL(prev.url);
  }
  uiState.visionPhotos[slotIdx] = null;
  uiState.visionFeedback = null;
  renderActiveTab();
}

async function executeBackendMutation(type, data, successMsg) {
  if (uiState.demoMode) {
    showToast('Desative o Modo Demo para gravar alterações no campeonato oficial.');
    return;
  }
  try {
    await client.sendCommand(type, data);
    if (successMsg) showToast(successMsg);
  } catch (err) {
    showToast(err.message || 'Erro ao salvar alteração.');
  }
}

function wireEvents() {
  // Navegação inferior
  document.querySelectorAll('.nav-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  // Botões fixos do cabeçalho e modais
  document.getElementById('toggleDemoBtn').addEventListener('click', () => {
    uiState.demoMode = !uiState.demoMode;
    uiState.selectedParticipantId = null;
    uiState.roundDetailModalId = null;
    syncManualRowsWithRound(true);
    renderActiveTab();
    showToast(
      uiState.demoMode
        ? 'Modo Demonstração ativado (dados isolados do campeonato oficial).'
        : 'Retornando aos dados oficiais do campeonato.'
    );
  });

  document.getElementById('exitDemoBtn').addEventListener('click', () => {
    uiState.demoMode = false;
    uiState.selectedParticipantId = null;
    syncManualRowsWithRound(true);
    renderActiveTab();
  });

  document.getElementById('openLeagueModalBtn').addEventListener('click', () => {
    uiState.leagueModalOpen = true;
    renderLeagueModal();
  });

  document.getElementById('closeLeagueModalBtn').addEventListener('click', () => {
    uiState.leagueModalOpen = false;
    renderLeagueModal();
  });

  document.getElementById('closeRoundModalBtn').addEventListener('click', () => {
    uiState.roundDetailModalId = null;
    renderRoundDetailModal();
  });

  // Delegação central de cliques
  document.addEventListener('click', async (event) => {
    if (event.target.id === 'leagueModalBackdrop') {
      uiState.leagueModalOpen = false;
      renderLeagueModal();
      return;
    }
    if (event.target.id === 'roundModalBackdrop') {
      uiState.roundDetailModalId = null;
      renderRoundDetailModal();
      return;
    }

    if (event.target.id === 'validateVisionContractBtn') {
      const photos = uiState.visionPhotos.filter(Boolean);
      const descriptors = photos.map((p) => ({
        name: p.name,
        mimeType: p.mimeType,
        sizeBytes: p.sizeBytes,
        width: p.width,
        height: p.height
      }));

      try {
        validateVisionUploadDescriptor({
          roundId: uiState.submitRoundId,
          captureScope: uiState.submitCaptureScope,
          images: descriptors
        });

        if (!uiState.demoMode && client.current.state) {
          const res = await client.prepareVisionUpload({
            championshipId: getActiveData().activeChampionship?.id,
            roundId: uiState.submitRoundId,
            captureScope: uiState.submitCaptureScope,
            images: descriptors
          });
          uiState.visionFeedback = {
            title: `Contrato validado (${photos.length} imagem(ns))`,
            message: res?.extra?.message || 'Imagens validadas em memória e descartadas sem persistência.'
          };
        } else {
          uiState.visionFeedback = {
            title: `Pré-validação concluída (${photos.length} imagem(ns))`,
            message: 'Formato, dimensões e contrato de deduplicação prontos. A chamada à API Gemini Vision será conectada na próxima etapa.'
          };
        }
        renderActiveTab();
      } catch (err) {
        showToast(err.message || 'Falha ao validar imagens selecionadas.');
      }
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    switch (action) {
      case 'set-standings-filter':
        uiState.standingsFilter = actionEl.dataset.filter;
        renderHomeView();
        break;

      case 'switch-tab':
        switchTab(actionEl.dataset.tab);
        break;

      case 'enable-demo':
        uiState.demoMode = true;
        uiState.selectedParticipantId = null;
        syncManualRowsWithRound(true);
        renderActiveTab();
        break;

      case 'disable-demo':
        uiState.demoMode = false;
        uiState.selectedParticipantId = null;
        syncManualRowsWithRound(true);
        renderActiveTab();
        break;

      case 'open-league-modal':
        uiState.leagueModalOpen = true;
        renderLeagueModal();
        break;

      case 'open-round-detail':
        uiState.roundDetailModalId = actionEl.dataset.roundId;
        uiState.roundDetailTab = 'RACE';
        renderRoundDetailModal();
        break;

      case 'set-round-modal-tab':
        uiState.roundDetailTab = actionEl.dataset.rtab;
        renderRoundDetailModal();
        break;

      case 'jump-submit-round':
      case 'edit-round-result':
        uiState.roundDetailModalId = null;
        uiState.submitRoundId = actionEl.dataset.roundId;
        uiState.manualEditorOpen = true;
        syncManualRowsWithRound(true);
        switchTab('submit');
        break;

      case 'toggle-calendar-edit':
        uiState.calendarEditMode = !uiState.calendarEditMode;
        renderCalendarView();
        break;

      case 'move-round': {
        const data = getActiveData();
        const rId = actionEl.dataset.roundId;
        const dir = Number(actionEl.dataset.dir);
        const ids = data.rounds.map((r) => r.id);
        const idx = ids.indexOf(rId);
        const targetIdx = idx + dir;
        if (idx >= 0 && targetIdx >= 0 && targetIdx < ids.length) {
          [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
          await executeBackendMutation(
            'reorder-rounds',
            { championshipId: data.activeChampionship?.id, orderedRoundIds: ids },
            'Ordem do calendário atualizada.'
          );
        }
        break;
      }

      case 'remove-round': {
        const data = getActiveData();
        await executeBackendMutation(
          'remove-round',
          { championshipId: data.activeChampionship?.id, roundId: actionEl.dataset.roundId },
          'Etapa removida do calendário.'
        );
        break;
      }

      case 'select-stats-participant':
        uiState.selectedParticipantId = actionEl.dataset.participantId;
        renderStatsView();
        break;

      case 'set-evolution-mode':
        uiState.evolutionChartMode = actionEl.dataset.mode;
        renderStatsView();
        break;

      case 'remove-vision-photo':
        clearVisionPhoto(Number(actionEl.dataset.slot));
        break;

      case 'toggle-manual-editor':
        uiState.manualEditorOpen = !uiState.manualEditorOpen;
        if (uiState.manualEditorOpen) syncManualRowsWithRound(false);
        renderSubmitView();
        break;

      case 'set-manual-mode':
        uiState.manualSessionMode = actionEl.dataset.mode;
        renderSubmitView();
        break;

      case 'remove-participant': {
        const data = getActiveData();
        await executeBackendMutation(
          'remove-participant',
          { championshipId: data.activeChampionship?.id, participantId: actionEl.dataset.participantId },
          'Vaga de piloto liberada.'
        );
        break;
      }

      default:
        break;
    }
  });

  // Delegação de mudanças em inputs e selects
  document.addEventListener('change', async (event) => {
    const target = event.target;

    if (target.dataset.visionSlot !== undefined) {
      const slotIdx = Number(target.dataset.visionSlot);
      const file = target.files?.[0];
      if (file) {
        await handleVisionFileSelected(slotIdx, file);
      }
      target.value = '';
      return;
    }

    if (target.id === 'statsCircuitFilterSelect') {
      uiState.selectedCircuitFilterId = target.value;
      renderStatsView();
      return;
    }

    if (target.id === 'submitRoundSelect') {
      uiState.submitRoundId = target.value;
      uiState.visionFeedback = null;
      syncManualRowsWithRound(true);
      renderSubmitView();
      return;
    }

    if (target.id === 'submitScopeSelect') {
      uiState.submitCaptureScope = target.value;
      uiState.visionFeedback = null;
      return;
    }

    if (target.id === 'switchChampionshipSelect') {
      await executeBackendMutation(
        'select-championship',
        { championshipId: target.value },
        'Campeonato ativo alterado.'
      );
      return;
    }

    if (target.dataset.action === 'change-round-date') {
      const data = getActiveData();
      await executeBackendMutation(
        'update-round',
        {
          championshipId: data.activeChampionship?.id,
          roundId: target.dataset.roundId,
          raceDate: target.value || null
        },
        'Data da etapa atualizada.'
      );
      return;
    }

    if (target.dataset.manualField) {
      const idx = Number(target.dataset.rowIdx);
      const field = target.dataset.manualField;
      const row = uiState.manualRows[idx];
      if (!row) return;

      if (field === 'driverId') {
        const newDriverId = target.value;
        // Troca automática caso outro slot já esteja com esse piloto para facilitar ordenação rápida
        const otherRow = uiState.manualRows.find((r, i) => i !== idx && r.driverId === newDriverId);
        if (otherRow) {
          otherRow.driverId = row.driverId;
        }
        row.driverId = newDriverId;
      } else if (field === 'qualifyingPosition') {
        row.qualifyingPosition = target.value ? Number(target.value) : '';
      } else if (field === 'status') {
        row.status = target.value;
        if (row.status === 'DSQ') row.fastestLap = false;
      } else if (field === 'fastestLap') {
        const checked = target.checked;
        uiState.manualRows.forEach((r, i) => {
          r.fastestLap = i === idx ? checked : false;
        });
      }
      renderSubmitView();
    }
  });

  // Delegação de formulários
  document.addEventListener('submit', async (event) => {
    const form = event.target;

    if (form.id === 'addRoundForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      await executeBackendMutation(
        'add-round',
        {
          championshipId: data.activeChampionship?.id,
          circuitId: fd.get('circuitId'),
          raceDate: fd.get('raceDate') || null
        },
        'Etapa adicionada ao calendário.'
      );
      form.reset();
      return;
    }

    if (form.id === 'addParticipantForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      await executeBackendMutation(
        'upsert-participant',
        {
          championshipId: data.activeChampionship?.id,
          name: fd.get('name'),
          driverId: fd.get('driverId')
        },
        'Participante vinculado ao piloto!'
      );
      form.reset();
      return;
    }

    if (form.id === 'updateChampionshipForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      await executeBackendMutation(
        'update-championship',
        {
          championshipId: data.activeChampionship?.id,
          name: fd.get('name'),
          season: data.activeChampionship?.season || 2025,
          status: fd.get('status')
        },
        'Dados do campeonato atualizados.'
      );
      return;
    }

    if (form.id === 'createChampionshipForm') {
      event.preventDefault();
      const fd = new FormData(form);
      await executeBackendMutation(
        'create-championship',
        {
          name: fd.get('name'),
          season: Number(fd.get('season') || 2025)
        },
        'Novo campeonato criado!'
      );
      form.reset();
      return;
    }

    if (form.id === 'connectionConfigForm') {
      event.preventDefault();
      const fd = new FormData(form);
      try {
        setClientActorLabel(fd.get('actorLabel'));
        setServerBaseUrlOverride(fd.get('serverUrl'));
        await client.connect();
        showToast('Configurações de conexão atualizadas.');
      } catch (err) {
        showToast(err.message || 'Endereço de servidor inválido.');
      }
      return;
    }

    if (form.id === 'manualResultForm') {
      event.preventDefault();
      const data = getActiveData();
      const positionsPayload = uiState.manualRows.map((r, idx) => ({
        driverId: r.driverId,
        qualifyingPosition:
          uiState.manualSessionMode === 'QUALIFYING_ONLY'
            ? idx + 1
            : (r.qualifyingPosition === '' ? null : Number(r.qualifyingPosition)),
        finishPosition: idx + 1,
        status: uiState.manualSessionMode === 'QUALIFYING_ONLY' ? 'FINISHED' : r.status,
        fastestLap: uiState.manualSessionMode === 'QUALIFYING_ONLY' ? false : Boolean(r.fastestLap)
      }));

      await executeBackendMutation(
        'save-round-result',
        {
          championshipId: data.activeChampionship?.id,
          roundId: uiState.submitRoundId,
          sessionMode: uiState.manualSessionMode,
          positions: positionsPayload
        },
        uiState.manualSessionMode === 'QUALIFYING_ONLY'
          ? 'Grid de largada salvo com sucesso!'
          : 'Resultado oficial salvo! Classificação e estatísticas recalculadas.'
      );
    }
  });
}

// Ponte nativa para o botão Voltar do Android (Capacitor MainActivity), seguindo padrão do Panelinha
window.F125Navigation = {
  back() {
    if (uiState.roundDetailModalId) {
      uiState.roundDetailModalId = null;
      renderRoundDetailModal();
      return true;
    }
    if (uiState.leagueModalOpen) {
      uiState.leagueModalOpen = false;
      renderLeagueModal();
      return true;
    }
    if (uiState.activeTab !== 'home') {
      switchTab('home');
      return true;
    }
    return false;
  }
};

client.subscribe(({ event }) => {
  if (event?.type === 'round-result-saved') {
    syncManualRowsWithRound(true);
  }
  renderActiveTab();
});

wireEvents();
renderActiveTab();
client.connect();
