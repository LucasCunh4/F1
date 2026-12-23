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
  PRODUCTION_API_URL,
  isNativeAndroidRuntime,
  getServerBaseUrl,
  getServerBaseUrlOverride,
  setServerBaseUrlOverride,
  getClientActorLabel,
  setClientActorLabel,
  resolveActiveUserProfile,
  saveUserProfileParticipant,
  saveUserProfileVisitor,
  getEffectiveActorName,
  isAdminUnlocked,
  setStoredAdminPin,
  clearStoredAdminPin
} from './config.mjs';
import { createRealtimeClient } from './connection.mjs';
import { buildIsolatedDemoState } from './demo-data.mjs';
import { renderPositionDistributionSvg, renderPerformanceEvolutionSvg } from './charts.mjs';
import { compressImageForVision } from './image-utils.mjs';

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
  profileModalOpen: false,
  profileAutoPrompted: false,

  adminPinModal: {
    open: false,
    reason: '',
    error: '',
    busy: false,
    showPin: false,
    resolve: null
  },

  confirmModal: {
    open: false,
    kicker: 'CONFIRMAÇÃO',
    title: '',
    message: '',
    confirmLabel: 'Confirmar',
    danger: true,
    resolve: null
  },

  // Aba 4: Enviar resultado + Gemini Vision
  submitRoundId: '',
  submitCaptureScope: 'RACE',
  visionPhotos: [null, null], // [{ url, base64Data, name, mimeType, originalBytes, sizeBytes, width, height }]
  visionCompressingSlot: null,
  visionAnalyzing: false,
  visionError: '',
  visionErrorDetail: '',
  visionSummary: null,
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

function getUserProfile(data = getActiveData()) {
  return resolveActiveUserProfile(data.participants || [], data.drivers || []);
}

function getMyParticipantId(data = getActiveData()) {
  const profile = getUserProfile(data);
  return profile.mode === 'participant' ? profile.participant?.id || null : null;
}

function getMyDriverId(data = getActiveData()) {
  const profile = getUserProfile(data);
  return profile.mode === 'participant' ? profile.participant?.driverId || null : null;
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
  const profile = getUserProfile(data);

  document.getElementById('headerChampionshipName').textContent =
    champ?.name || 'Campeonato F1 25';
  document.getElementById('headerSeasonBadge').textContent =
    `TEMPORADA ${champ?.season || 2025} · ${formatChampStatus(champ?.status).toUpperCase()}`;

  const organizerBtn = document.getElementById('organizerStatusBtn');
  if (organizerBtn) {
    organizerBtn.classList.toggle('hidden', uiState.demoMode || !isAdminUnlocked());
  }

  const profileDot = document.getElementById('headerProfileDot');
  const profileLabel = document.getElementById('headerProfileLabel');
  if (profileDot && profileLabel) {
    if (profile.mode === 'participant' && profile.participant) {
      profileDot.classList.remove('hidden');
      profileDot.style.setProperty('--profile-color', profile.driver?.teamColor || '#00D2BE');
      const codeSuffix = profile.driver?.code ? ` · ${profile.driver.code}` : '';
      profileLabel.textContent = `${profile.participant.name}${codeSuffix}`;
    } else if (profile.mode === 'visitor') {
      profileDot.classList.add('hidden');
      profileLabel.textContent = '👁 Visitante';
    } else {
      profileDot.classList.add('hidden');
      profileLabel.textContent = '👤 Perfil';
    }
  }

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
  const myDriverId = getMyDriverId(data);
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
          Este aplicativo nunca grava resultados oficiais apenas no aparelho local. Verifique sua conexão ou configure o servidor em <strong>Pilotos &amp; Liga</strong>, ou ative o <strong>Modo Demo</strong> para explorar os recursos visuais.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-primary" data-action="open-league-modal">Configurar Servidor / Liga</button>
          <button type="button" class="btn btn-sm btn-secondary" data-action="enable-demo">Explorar Dados Demonstrativos</button>
        </div>
      </div>
    `
    : '';

  const leaderIsMe = Boolean(leader && myDriverId && leader.driverId === myDriverId);
  const leaderHtml = leader
    ? `
      <div class="podium-grid">
        <article class="leader-card ${leaderIsMe ? 'is-me' : ''}" style="--team-color:${escapeHtml(leader.teamColor)}">
          <span class="leader-team-bar"></span>
          <span class="leader-number-watermark">#${escapeHtml(leader.carNumber)}</span>
          <div class="leader-top">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="pos-badge pos-1">P1 · LÍDER</span>
              ${leader.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(leader.participantName)}</span>` : ''}
              ${leaderIsMe ? `<span class="me-badge">VOCÊ</span>` : ''}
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
            const entryIsMe = Boolean(myDriverId && entry.driverId === myDriverId);
            return `
              <article class="chaser-card ${entryIsMe ? 'is-me' : ''}" style="--team-color:${escapeHtml(entry.teamColor)}">
                <span class="leader-team-bar"></span>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
                  <span class="pos-badge pos-${posNum}">P${posNum}</span>
                  <div style="display:flex;align-items:center;gap:5px">
                    ${entryIsMe ? `<span class="me-badge">VOCÊ</span>` : ''}
                    ${entry.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(entry.participantName)}</span>` : `<span class="season-tag">IA</span>`}
                  </div>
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
    ? filteredStandings.map((row) => {
        const isMe = Boolean(myDriverId && row.driverId === myDriverId);
        return `
          <div class="standings-row ${row.isParticipant ? 'is-human' : ''} ${isMe ? 'is-me' : ''}" style="--team-color:${escapeHtml(row.teamColor)}">
            <div class="st-pos ${row.position <= 3 ? `top-${row.position}` : ''}">${row.position}</div>
            <div class="st-driver-cell">
              <span class="st-team-stripe"></span>
              <div class="st-driver-info">
                <div class="st-driver-line">
                  <span>${escapeHtml(row.flag)}</span>
                  <span class="st-driver-name">${escapeHtml(row.driverName)}</span>
                  ${row.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(row.participantName)}</span>` : ''}
                  ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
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
        `;
      }).join('')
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

  const myParticipantId = getMyParticipantId(data);
  const orderedParticipants = myParticipantId
    ? [
        ...participants.filter((p) => p.id === myParticipantId),
        ...participants.filter((p) => p.id !== myParticipantId)
      ]
    : participants;

  if (!uiState.selectedParticipantId || !participants.some((p) => p.id === uiState.selectedParticipantId)) {
    uiState.selectedParticipantId =
      (myParticipantId && participants.some((p) => p.id === myParticipantId))
        ? myParticipantId
        : orderedParticipants[0].id;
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
  const selectedIsMe = Boolean(myParticipantId && profile.participant.id === myParticipantId);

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

    <!-- Seletor de Participantes Humanos (priorizando o perfil selecionado no dispositivo) -->
    <div class="participant-pills" role="tablist" aria-label="Selecionar participante humano">
      ${orderedParticipants.map((p) => {
        const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
        const isSelected = p.id === uiState.selectedParticipantId;
        const isMe = Boolean(myParticipantId && p.id === myParticipantId);
        return `
          <button
            type="button"
            class="participant-pill-btn ${isSelected ? 'active' : ''} ${isMe ? 'is-me' : ''}"
            data-action="select-stats-participant"
            data-participant-id="${escapeHtml(p.id)}"
          >
            <span style="width:4px;height:28px;border-radius:3px;background:${escapeHtml(d?.teamColor || '#888')}"></span>
            <div>
              <div style="font-weight:800;font-size:0.88rem;display:flex;align-items:center;gap:5px">
                <span>👤 ${escapeHtml(p.name)}</span>
                ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
              </div>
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
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="participant-tag">👤 PARTICIPANTE: ${escapeHtml(profile.participant.name)}</span>
            ${selectedIsMe ? `<span class="me-badge">SEU PERFIL</span>` : ''}
          </div>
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
   4. TELA ENVIAR RESULTADO (GEMINI VISION + GRADE DE CONFERÊNCIA OFICIAL)
   ========================================================================== */
function isOverwritingConfirmedSession(round, sessionMode) {
  if (!round?.result) return false;
  const status = round.result.processingStatus;
  if (status === 'CONFIRMED') return true;
  if (status === 'QUALIFYING_RECORDED' && String(sessionMode || 'FULL').toUpperCase() === 'QUALIFYING_ONLY') {
    return true;
  }
  return false;
}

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
          <span class="section-kicker">LEITURA POR IA &amp; CONFERÊNCIA</span>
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
  const reviewRowsCount = uiState.manualRows.filter((r) => r.needsReview).length;
  const selectedRound = rounds.find((r) => r.id === uiState.submitRoundId) || null;
  const willOverwriteConfirmed = isOverwritingConfirmedSession(selectedRound, uiState.manualSessionMode);

  const slotsHtml = [0, 1].map((slotIdx) => {
    const photo = uiState.visionPhotos[slotIdx];
    const isCompressing = uiState.visionCompressingSlot === slotIdx;
    const slotTitle = slotIdx === 0
      ? 'Imagem 1 · Parte Superior do Grid (ex.: 1º ao 10º)'
      : 'Imagem 2 · Parte Inferior do Grid (Opcional · ex.: 11º ao 20º)';

    return `
      <div class="upload-slot-card ${photo ? 'has-image' : ''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <strong style="font-size:0.86rem">${slotTitle}</strong>
          <span class="season-tag">
            ${isCompressing
              ? 'COMPRIMINDO...'
              : photo
                ? `${(photo.sizeBytes / 1024).toFixed(0)} KB · JPEG`
                : `SLOT ${slotIdx + 1}/${MAX_VISION_IMAGES}`}
          </span>
        </div>

        ${isCompressing ? `
          <div class="upload-preview-frame" style="flex-direction:column;gap:8px;padding:14px;text-align:center">
            <span class="vision-spinner"></span>
            <span style="font-size:0.8rem;color:var(--text-secondary)">Otimizando imagem via canvas (máx. 1280px)...</span>
          </div>
        ` : photo ? `
          <div class="upload-preview-frame">
            <img src="${escapeHtml(photo.url)}" alt="Pré-visualização da captura ${slotIdx + 1}">
          </div>
          <div style="font-size:0.76rem;color:var(--text-secondary);display:flex;justify-content:space-between;gap:8px">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(photo.name)}</span>
            <span class="tabular" style="flex-shrink:0">${photo.width}×${photo.height}px</span>
          </div>
          <div class="upload-actions-row">
            <label class="btn btn-xs btn-secondary" for="galleryInput-${slotIdx}">Substituir (Galeria)</label>
            <label class="btn btn-xs btn-secondary" for="cameraInput-${slotIdx}">Nova Foto (Câmera)</label>
            <button type="button" class="btn btn-xs btn-danger" data-action="remove-vision-photo" data-slot="${slotIdx}" ${uiState.visionAnalyzing ? 'disabled' : ''}>Remover</button>
          </div>
        ` : `
          <div class="upload-preview-frame" style="flex-direction:column;gap:6px;padding:14px;text-align:center">
            <span style="font-size:1.5rem">📸</span>
            <span style="font-size:0.8rem;color:var(--text-muted)">Selecione ou fotografe a tela de resultados do F1 25</span>
          </div>
          <div class="upload-actions-row">
            <label class="btn btn-sm btn-secondary" style="flex:1" for="galleryInput-${slotIdx}">Escolher da Galeria</label>
            <label class="btn btn-sm btn-outline" style="flex:1" for="cameraInput-${slotIdx}">Usar Câmera</label>
          </div>
        `}

        <input id="galleryInput-${slotIdx}" type="file" accept="image/*" class="hidden" data-vision-slot="${slotIdx}" ${uiState.visionAnalyzing ? 'disabled' : ''}>
        <input id="cameraInput-${slotIdx}" type="file" accept="image/*" capture="environment" class="hidden" data-vision-slot="${slotIdx}" ${uiState.visionAnalyzing ? 'disabled' : ''}>
      </div>
    `;
  }).join('');

  const visionSummaryHtml = uiState.visionSummary
    ? `
      <div class="vision-summary-box ${uiState.visionSummary.warnings?.length ? 'has-warnings' : ''}" style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div>
            <strong style="color:${uiState.visionSummary.warnings?.length ? 'var(--amber)' : 'var(--emerald)'};font-size:0.88rem">
              ${uiState.visionSummary.warnings?.length ? '⚠️ Leitura concluída com itens para revisão' : '✓ Leitura por IA concluída com sucesso'}
            </strong>
            <div style="font-size:0.77rem;color:var(--text-secondary);margin-top:2px">
              ${uiState.visionSummary.extractedCount}/20 pilotos extraídos · Modelo <span class="tabular">${escapeHtml(uiState.visionSummary.model)}</span> · Imagens descartadas da memória
            </div>
          </div>
          ${reviewRowsCount > 0 ? `
            <button type="button" class="btn btn-xs btn-outline" data-action="dismiss-all-row-warnings">
              Marcar ${reviewRowsCount} alerta(s) como conferidos
            </button>
          ` : ''}
        </div>
        ${uiState.visionSummary.generalNotes ? `
          <p style="margin:6px 0 0;font-size:0.79rem;color:var(--text-secondary)">
            Observação da IA: ${escapeHtml(uiState.visionSummary.generalNotes)}
          </p>
        ` : ''}
        ${uiState.visionSummary.warnings?.length ? `
          <ul class="vision-warnings-list">
            ${uiState.visionSummary.warnings.map((w) => `
              <li class="vision-warning-item sev-${escapeHtml(w.severity || 'warning')}">${escapeHtml(w.message)}</li>
            `).join('')}
          </ul>
        ` : ''}
      </div>
    `
    : '';

  const manualGridHtml = uiState.manualEditorOpen
    ? `
      <form id="manualResultForm" style="margin-top:14px">
        ${visionSummaryHtml}

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div class="segmented-control">
            <button type="button" class="seg-btn ${uiState.manualSessionMode === 'FULL' ? 'active' : ''}" data-action="set-manual-mode" data-mode="FULL">
              Classificação + Corrida Oficial
            </button>
            <button type="button" class="seg-btn ${uiState.manualSessionMode === 'QUALIFYING_ONLY' ? 'active' : ''}" data-action="set-manual-mode" data-mode="QUALIFYING_ONLY">
              Apenas Grid de Largada (Qualifying)
            </button>
          </div>
          <span style="font-size:0.78rem;color:var(--text-muted)">Use ↑/↓ para ajustar posições rapidamente no celular</span>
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
            const rowHasWarning = Boolean(row.needsReview);
            const rowNotes = Array.isArray(row.warningMessages) && row.warningMessages.length > 0
              ? row.warningMessages.join(' · ')
              : (row.notes || '');

            return `
              <div class="manual-grid-row ${rowHasWarning ? 'needs-review' : ''}" style="border-left:3px solid ${escapeHtml(selectedDriver?.teamColor || '#666')}">
                <div class="pos-badge ${posNumber <= 3 ? `pos-${posNumber}` : ''}">${posNumber}º</div>

                <select class="select-control" style="padding:7px 9px;font-size:0.84rem" data-manual-field="driverId" data-row-idx="${idx}" aria-label="Piloto na posição ${posNumber}">
                  ${data.drivers.map((d) => `
                    <option value="${escapeHtml(d.id)}" ${d.id === row.driverId ? 'selected' : ''}>
                      ${escapeHtml(d.flag)} ${escapeHtml(d.name)} (${escapeHtml(d.teamName)})
                    </option>
                  `).join('')}
                </select>

                <div class="row-move-btns">
                  <button type="button" class="row-move-btn" data-action="move-manual-row" data-row-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Subir uma posição" aria-label="Subir piloto da posição ${posNumber}">↑</button>
                  <button type="button" class="row-move-btn" data-action="move-manual-row" data-row-idx="${idx}" data-dir="1" ${idx === uiState.manualRows.length - 1 ? 'disabled' : ''} title="Descer uma posição" aria-label="Descer piloto da posição ${posNumber}">↓</button>
                </div>

                <div class="manual-row-controls">
                  ${uiState.manualSessionMode === 'FULL' ? `
                    <input
                      type="number"
                      min="1"
                      max="20"
                      placeholder="Largada (1-20)"
                      value="${escapeHtml(row.qualifyingPosition ?? '')}"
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
                    <span style="grid-column:1/-1;font-size:0.76rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center">
                      <span>${posNumber === 1 ? '⚡ POLE POSITION (0 pts)' : `${posNumber}ª posição no grid de largada`}</span>
                      ${row.aiExtracted ? `<span class="ai-meta-chip">IA ${Math.round((row.confidence || 1) * 100)}%${row.deduplicated ? ' · 2 fotos' : ''}</span>` : ''}
                    </span>
                  `}
                </div>

                ${rowHasWarning ? `
                  <div class="manual-row-note">
                    <span>⚠️ ${escapeHtml(rowNotes || 'Revise o piloto e o status desta posição.')}</span>
                    <button type="button" class="btn btn-xs btn-outline" data-action="dismiss-row-warning" data-row-idx="${idx}">✓ Conferido</button>
                  </div>
                ` : (row.aiExtracted && row.deduplicated && uiState.manualSessionMode === 'FULL' ? `
                  <div style="grid-column:1/-1;display:flex;justify-content:flex-end">
                    <span class="ai-meta-chip">Deduplicado nas 2 fotos · ${Math.round((row.confidence || 1) * 100)}%</span>
                  </div>
                ` : '')}
              </div>
            `;
          }).join('')}
        </div>

        <div style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="display:flex;flex-direction:column;gap:4px">
            <span style="font-size:0.78rem;color:var(--text-secondary)">
              ${reviewRowsCount > 0 ? `⚠️ ${reviewRowsCount} posição(ões) marcada(s) para revisão.` : '✓ Grade pronta para confirmação oficial.'}
            </span>
            ${willOverwriteConfirmed ? `
              <span style="font-size:0.74rem;color:var(--amber)">
                🔒 Esta etapa já possui resultado oficial confirmado. Sobrescrever exige PIN de organizador.
              </span>
            ` : ''}
          </div>
          <button type="submit" class="btn btn-primary" ${uiState.demoMode ? 'disabled title="Desative o Modo Demo para gravar no banco oficial"' : ''}>
            ${willOverwriteConfirmed
              ? (isAdminUnlocked() ? 'Sobrescrever Resultado Oficial' : '🔒 Sobrescrever Resultado (PIN)')
              : 'Confirmar e Salvar Resultado Oficial'}
          </button>
        </div>
      </form>
    `
    : '';

  const submitterLabel = getEffectiveActorName(data.participants, data.drivers) || 'Não identificado';

  container.innerHTML = `
    <div class="section-header">
      <div>
        <span class="section-kicker">GEMINI VISION &amp; CONFERÊNCIA</span>
        <h2 class="section-title">Enviar Resultado da Etapa</h2>
      </div>
      <button type="button" class="btn btn-xs btn-secondary" data-action="open-profile-modal">
        Enviando como: <strong>${escapeHtml(submitterLabel)}</strong> · Trocar
      </button>
    </div>

    <!-- Seleção de Etapa e Captura por Imagem -->
    <div class="card">
      <div class="form-row cols-3">
        <div class="field-group">
          <label class="field-label" for="submitRoundSelect">Etapa / Circuito do Campeonato</label>
          <select id="submitRoundSelect" class="select-control" ${uiState.visionAnalyzing ? 'disabled' : ''}>
            ${rounds.map((r) => `
              <option value="${escapeHtml(r.id)}" ${r.id === uiState.submitRoundId ? 'selected' : ''}>
                Etapa ${r.roundNumber} — ${escapeHtml(r.circuit?.flag || '🏁')} ${escapeHtml(r.circuit?.grandPrix || 'Etapa')} (${formatRoundStatus(r.status).label})
              </option>
            `).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="submitScopeSelect">Sessão Capturada</label>
          <select id="submitScopeSelect" class="select-control" ${uiState.visionAnalyzing ? 'disabled' : ''}>
            ${VISION_CAPTURE_SCOPES.map((sc) => `
              <option value="${escapeHtml(sc.id)}" ${sc.id === uiState.submitCaptureScope ? 'selected' : ''}>
                ${escapeHtml(sc.label)}
              </option>
            `).join('')}
          </select>
        </div>
        <div class="field-group">
          <span class="field-label">Fotos Prontas</span>
          <div class="input-control tabular" style="text-align:center;font-weight:800">
            ${selectedCount} / ${MAX_VISION_IMAGES}
          </div>
        </div>
      </div>

      <!-- Slots para até 2 fotografias -->
      <div class="upload-slots-grid">
        ${slotsHtml}
      </div>

      ${uiState.visionAnalyzing ? `
        <div class="vision-loading-panel" role="status" aria-live="polite">
          <span class="vision-spinner"></span>
          <div>
            <strong style="display:block;font-size:0.9rem;color:var(--text-primary)">Analisando imagens com IA...</strong>
            <span style="font-size:0.79rem;color:var(--text-secondary)">
              Reconhecendo pilotos de 2025, status de chegada, volta mais rápida e deduplicando posições no Gemini Vision.
            </span>
          </div>
        </div>
      ` : ''}

      ${uiState.visionError ? `
        <div class="vision-error-box" role="alert">
          <strong style="display:block;margin-bottom:3px">Não foi possível concluir a leitura automática</strong>
          <span>${escapeHtml(uiState.visionError)}</span>
          ${uiState.visionErrorDetail ? `
            <div class="tabular" style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.12);font-size:0.74rem;color:rgba(254,202,202,0.85);word-break:break-word">
              ${escapeHtml(uiState.visionErrorDetail)}
            </div>
          ` : ''}
        </div>
      ` : ''}

      <div style="margin-top:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <span style="font-size:0.77rem;color:var(--text-muted)">
          Compressão automática JPEG (~1280px) no aparelho · Descarte imediato no servidor (sem salvar fotos).
        </span>
        <button
          id="analyzeVisionBtn"
          type="button"
          class="btn btn-primary"
          ${selectedCount === 0 || uiState.visionAnalyzing || uiState.visionCompressingSlot !== null || uiState.demoMode ? 'disabled' : ''}
          ${uiState.demoMode ? 'title="Desative o Modo Demo para usar a leitura por IA no servidor oficial"' : ''}
        >
          ${uiState.visionAnalyzing
            ? 'Analisando imagens com IA...'
            : uiState.demoMode
              ? 'IA disponível no Campeonato Oficial'
              : 'Ler Resultado com IA (Gemini Vision)'}
        </button>
      </div>
    </div>

    <!-- Grade de Conferência e Lançamento Oficial no Banco SQLite -->
    <div id="conferenceSectionCard" class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <span class="section-kicker">CONFERÊNCIA HUMANA &amp; LANÇAMENTO OFICIAL</span>
          <h3 style="margin:2px 0 0;font-size:1.05rem">Grade Editável da Etapa (20 Pilotos)</h3>
          <p style="margin:3px 0 0;font-size:0.82rem;color:var(--text-secondary)">
            Preenchida automaticamente pela leitura por IA ou disponível manualmente sem foto. Ao confirmar, atualiza o campeonato em tempo real.
          </p>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" data-action="toggle-manual-editor">
          ${uiState.manualEditorOpen ? 'Recolher Grade' : 'Preencher / Editar Manualmente'}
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
  const myDriverId = getMyDriverId(data);

  const qualifyingOrdered = [...positions]
    .filter((p) => p.qualifyingPosition !== null)
    .sort((a, b) => a.qualifyingPosition - b.qualifyingPosition);

  const raceOrdered = [...positions].sort((a, b) => a.finishPosition - b.finishPosition);

  const body = document.getElementById('roundModalBody');
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
      <div style="display:flex;flex-direction:column;gap:5px">
        <div style="font-size:0.84rem;color:var(--text-secondary)">
          ${escapeHtml(round.circuit?.name || '')} · ${escapeHtml(round.circuit?.country || '')}
        </div>
        ${round.result.submittedBy ? `
          <div>
            <span class="submitter-chip">📝 Enviado por: <strong>${escapeHtml(round.result.submittedBy)}</strong></span>
          </div>
        ` : ''}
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
          <button type="button" class="btn btn-xs btn-danger" data-action="delete-round-result" data-round-id="${escapeHtml(round.id)}">
            Excluir Resultado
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
          const isMe = Boolean(myDriverId && p.driverId === myDriverId);
          const delta =
            p.status === 'FINISHED' && p.qualifyingPosition !== null
              ? p.qualifyingPosition - p.finishPosition
              : null;
          return `
            <div class="standings-row ${p.isParticipant ? 'is-human' : ''} ${isMe ? 'is-me' : ''}" style="grid-template-columns:38px minmax(0,1fr) 58px 66px 64px;--team-color:${escapeHtml(p.teamColor)}">
              <div class="st-pos ${p.finishPosition <= 3 && p.status === 'FINISHED' ? `top-${p.finishPosition}` : ''}">${p.finishPosition}</div>
              <div class="st-driver-cell">
                <span class="st-team-stripe"></span>
                <div class="st-driver-info">
                  <div class="st-driver-line">
                    <span>${escapeHtml(p.flag)}</span>
                    <span class="st-driver-name">${escapeHtml(p.driverName)}</span>
                    ${p.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(p.participantName)}</span>` : ''}
                    ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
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
        ${qualifyingOrdered.length > 0 ? qualifyingOrdered.map((p) => {
          const isMe = Boolean(myDriverId && p.driverId === myDriverId);
          return `
            <div class="standings-row ${p.isParticipant ? 'is-human' : ''} ${isMe ? 'is-me' : ''}" style="grid-template-columns:44px minmax(0,1fr) 90px;--team-color:${escapeHtml(p.teamColor)}">
              <div class="st-pos ${p.qualifyingPosition === 1 ? 'top-1' : ''}">P${p.qualifyingPosition}</div>
              <div class="st-driver-cell">
                <span class="st-team-stripe"></span>
                <div class="st-driver-info">
                  <div class="st-driver-line">
                    <span>${escapeHtml(p.flag)}</span>
                    <span class="st-driver-name">${escapeHtml(p.driverName)}</span>
                    ${p.isParticipant ? `<span class="participant-tag">👤 ${escapeHtml(p.participantName)}</span>` : ''}
                    ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
                  </div>
                  <div class="st-subline">${escapeHtml(p.teamName)}</div>
                </div>
              </div>
              <div style="text-align:right">
                ${p.qualifyingPosition === 1 ? `<span class="pole-badge">POLE POSITION</span>` : '<span style="font-size:0.75rem;color:var(--text-muted)">0 pts</span>'}
              </div>
            </div>
          `;
        }).join('') : `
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
  const adminUnlocked = isAdminUnlocked();
  const profile = getUserProfile(data);
  const defaultServerHint = isNativeAndroidRuntime()
    ? PRODUCTION_API_URL
    : (typeof window !== 'undefined' ? window.location.origin : PRODUCTION_API_URL);

  const body = document.getElementById('leagueModalBody');
  body.innerHTML = `
    ${uiState.demoMode ? `
      <div class="pipeline-box" style="margin-bottom:14px;border-left-color:var(--amber)">
        <strong style="color:var(--amber)">Modo Demonstração Ativo</strong>
        <p style="margin:3px 0 8px">Desative o Modo Demo para cadastrar participantes e gerenciar o campeonato oficial no banco compartilhado.</p>
        <button type="button" class="btn btn-xs btn-secondary" data-action="disable-demo">Voltar ao Campeonato Oficial</button>
      </div>
    ` : `
      <div class="organizer-status-card ${adminUnlocked ? 'unlocked' : ''}">
        <div>
          <span class="section-kicker" style="color:${adminUnlocked ? 'var(--emerald)' : 'var(--amber)'}">
            ${adminUnlocked ? 'MODO ORGANIZADOR DESTRAVADO' : 'PROTEÇÃO POR PIN DE ORGANIZADOR'}
          </span>
          <div style="font-size:0.84rem;color:var(--text-secondary);margin-top:2px">
            ${adminUnlocked
              ? 'Ações administrativas da liga, calendário e correções oficiais estão liberadas neste dispositivo.'
              : 'Alterar vagas de pilotos, editar o calendário ou sobrescrever resultados confirmados exige o PIN de organizador.'}
          </div>
        </div>
        ${adminUnlocked ? `
          <button type="button" class="btn btn-xs btn-outline" data-action="lock-organizer">🔒 Travar / Sair</button>
        ` : `
          <button type="button" class="btn btn-xs btn-primary" data-action="unlock-organizer">🔓 Destravar com PIN</button>
        `}
      </div>
    `}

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
          <button type="submit" class="btn btn-primary">${adminUnlocked ? 'Vincular' : '🔒 Vincular'}</button>
        </form>
      ` : ''}

      ${data.participants.length > 0 ? `
        <div style="display:flex;flex-direction:column;gap:8px">
          ${data.participants.map((p) => {
            const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
            const isMe = profile.mode === 'participant' && profile.participant?.id === p.id;
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;background:var(--surface-2);border-radius:var(--radius-sm);border-left:3px solid ${escapeHtml(d?.teamColor || '#888')}">
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <strong style="font-size:0.9rem">👤 ${escapeHtml(p.name)}</strong>
                    ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
                  </div>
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
          <button type="submit" class="btn btn-secondary">${adminUnlocked ? 'Salvar' : '🔒 Salvar'}</button>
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
            <button type="submit" class="btn btn-primary">${adminUnlocked ? 'Criar' : '🔒 Criar'}</button>
          </form>
        </details>
      </div>
    ` : ''}

    <!-- Conexão em Tempo Real (Cloudflare Worker / Perfil Local) -->
    <div class="card">
      <span class="section-kicker">SINCRONIZAÇÃO CLOUDFLARE WORKERS + WEBSOCKET</span>
      <h3 style="margin:2px 0 8px;font-size:1.02rem">Perfil Local e Conexão</h3>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 11px;background:var(--surface-2);border-radius:var(--radius-sm);margin-bottom:12px">
        <div style="font-size:0.83rem">
          <span style="color:var(--text-muted)">Perfil selecionado:</span>
          <strong>
            ${profile.mode === 'participant' && profile.participant
              ? `${escapeHtml(profile.participant.name)} (${escapeHtml(profile.driver?.name || profile.participant.driverId)})`
              : profile.mode === 'visitor'
                ? 'Visitante / Espectador'
                : 'Ainda não definido'}
          </strong>
        </div>
        <button type="button" class="btn btn-xs btn-secondary" data-action="open-profile-modal">Trocar Perfil</button>
      </div>

      <form id="connectionConfigForm" class="form-row">
        <div class="field-group">
          <label class="field-label" for="actorLabelInput">Apelido alternativo (usado apenas se estiver como Visitante)</label>
          <input id="actorLabelInput" name="actorLabel" maxlength="40" value="${escapeHtml(getClientActorLabel())}" placeholder="Ex.: Visitante" class="input-control">
        </div>
        <div class="field-group">
          <label class="field-label" for="serverUrlOverrideInput">
            Sobrescrever URL do Worker (opcional · padrão atual: ${escapeHtml(defaultServerHint)})
          </label>
          <input id="serverUrlOverrideInput" name="serverUrl" type="url" value="${escapeHtml(getServerBaseUrlOverride())}" placeholder="${escapeHtml(defaultServerHint)}" class="input-control">
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="submit" class="btn btn-sm btn-secondary">Salvar e Reconectar</button>
        </div>
      </form>
    </div>
  `;
}

/* ==========================================================================
   MODAL 3: SELEÇÃO DE PERFIL DO PARTICIPANTE (LOCALSTORAGE)
   ========================================================================== */
function renderProfileModal() {
  const backdrop = document.getElementById('profileModalBackdrop');
  if (!uiState.profileModalOpen) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  const data = getActiveData();
  const participants = data.participants || [];
  const currentProfile = getUserProfile(data);

  const body = document.getElementById('profileModalBody');
  body.innerHTML = `
    <p style="margin:0 0 12px;font-size:0.84rem;color:var(--text-secondary)">
      Escolha seu perfil de piloto na liga para destacar sua posição na classificação, priorizar suas estatísticas e identificar quem registrou novos resultados. Salvo apenas neste dispositivo.
    </p>

    <div class="profile-option-list">
      ${participants.map((p) => {
        const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
        const isActive = currentProfile.mode === 'participant' && currentProfile.participant?.id === p.id;
        return `
          <button
            type="button"
            class="profile-option-card ${isActive ? 'active' : ''}"
            style="--team-color:${escapeHtml(d?.teamColor || '#00D2BE')}"
            data-action="choose-profile-participant"
            data-participant-id="${escapeHtml(p.id)}"
          >
            <div style="min-width:0">
              <div style="font-weight:800;font-size:0.95rem;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span>👤 ${escapeHtml(p.name)}</span>
                ${isActive ? `<span class="me-badge">ATIVO</span>` : ''}
              </div>
              <div style="font-size:0.79rem;color:var(--text-secondary);margin-top:2px">
                ${escapeHtml(d?.flag || '')} ${escapeHtml(d?.name || p.driverId)} · ${escapeHtml(d?.teamName || '')}
              </div>
            </div>
            <span class="tabular" style="font-size:0.8rem;color:var(--text-muted);font-weight:700">
              #${escapeHtml(d?.carNumber || '—')}
            </span>
          </button>
        `;
      }).join('')}

      ${participants.length === 0 ? `
        <div class="modal-alert-info" style="margin-top:0;margin-bottom:4px">
          Nenhum participante humano cadastrado ainda neste campeonato. Você pode acessar como Visitante agora ou cadastrar participantes em <strong>Pilotos &amp; Liga</strong>.
        </div>
      ` : ''}

      <button
        type="button"
        class="profile-option-card ${currentProfile.mode === 'visitor' ? 'active' : ''}"
        style="--team-color:#7B8396"
        data-action="choose-profile-visitor"
      >
        <div>
          <div style="font-weight:800;font-size:0.95rem;display:flex;align-items:center;gap:6px">
            <span>👁 Visitante / Espectador</span>
            ${currentProfile.mode === 'visitor' ? `<span class="me-badge">ATIVO</span>` : ''}
          </div>
          <div style="font-size:0.79rem;color:var(--text-secondary);margin-top:2px">
            Acompanhar classificação, calendário e telemetria sem vincular a um piloto.
          </div>
        </div>
      </button>
    </div>
  `;
}

/* ==========================================================================
   MODAL 4: PIN DE ORGANIZADOR (CUSTOMIZADO DARK — SEM window.prompt/alert)
   ========================================================================== */
function renderAdminPinModal() {
  const backdrop = document.getElementById('adminPinModalBackdrop');
  const modal = uiState.adminPinModal;
  if (!modal.open) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  const body = document.getElementById('adminPinModalBody');
  const existingInput = document.getElementById('adminPinInput');
  const currentVal = existingInput ? existingInput.value : '';

  body.innerHTML = `
    <p style="margin:0 0 12px;font-size:0.85rem;color:var(--text-secondary)">
      ${escapeHtml(modal.reason || 'Informe o PIN de organizador para liberar ações administrativas neste dispositivo.')}
    </p>

    <form id="adminPinForm">
      <div class="field-group">
        <label class="field-label" for="adminPinInput">PIN de Organizador</label>
        <div class="pin-input-wrap">
          <input
            id="adminPinInput"
            name="pin"
            type="${modal.showPin ? 'text' : 'password'}"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            maxlength="64"
            placeholder="Digite o PIN..."
            class="input-control pin-input"
            value="${escapeHtml(currentVal)}"
            ${modal.busy ? 'disabled' : ''}
            required
          >
          <button
            type="button"
            class="btn btn-sm btn-secondary"
            data-action="toggle-pin-visibility"
            ${modal.busy ? 'disabled' : ''}
          >
            ${modal.showPin ? 'Ocultar' : 'Mostrar'}
          </button>
        </div>
      </div>

      ${modal.error ? `
        <div class="modal-alert-error" role="alert">
          ${escapeHtml(modal.error)}
        </div>
      ` : ''}

      <div class="modal-actions-row">
        <button type="button" class="btn btn-sm btn-ghost" data-action="cancel-admin-pin" ${modal.busy ? 'disabled' : ''}>
          Cancelar
        </button>
        <button type="submit" class="btn btn-sm btn-primary" ${modal.busy ? 'disabled' : ''}>
          ${modal.busy ? 'Validando PIN...' : 'Destravar Modo Organizador'}
        </button>
      </div>
    </form>
  `;

  if (!modal.busy) {
    requestAnimationFrame(() => {
      const input = document.getElementById('adminPinInput');
      if (input) input.focus();
    });
  }
}

function closeAdminPinModal(verified = false) {
  const resolver = uiState.adminPinModal.resolve;
  uiState.adminPinModal = {
    open: false,
    reason: '',
    error: '',
    busy: false,
    showPin: false,
    resolve: null
  };
  renderAdminPinModal();
  if (typeof resolver === 'function') {
    resolver(verified);
  }
}

function requestAdminPin(reason = '', initialError = '') {
  if (uiState.adminPinModal.open && typeof uiState.adminPinModal.resolve === 'function') {
    uiState.adminPinModal.resolve(false);
  }
  return new Promise((resolve) => {
    uiState.adminPinModal = {
      open: true,
      reason,
      error: initialError,
      busy: false,
      showPin: false,
      resolve
    };
    renderAdminPinModal();
  });
}

async function ensureAdminAccess(reason = '', initialError = '') {
  if (isAdminUnlocked()) return true;
  return requestAdminPin(reason, initialError);
}

/* ==========================================================================
   MODAL 5: CONFIRMAÇÃO CUSTOMIZADA (DARK — SEM window.confirm)
   ========================================================================== */
function renderConfirmModal() {
  const backdrop = document.getElementById('confirmModalBackdrop');
  const modal = uiState.confirmModal;
  if (!modal.open) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  document.getElementById('confirmModalKicker').textContent = modal.kicker || 'CONFIRMAÇÃO';
  document.getElementById('confirmModalTitle').textContent = modal.title || 'Confirmar ação';

  const body = document.getElementById('confirmModalBody');
  body.innerHTML = `
    <p style="margin:0;font-size:0.88rem;color:var(--text-secondary)">
      ${escapeHtml(modal.message)}
    </p>
    <div class="modal-actions-row">
      <button type="button" class="btn btn-sm btn-ghost" data-action="confirm-modal-no">Cancelar</button>
      <button type="button" class="btn btn-sm ${modal.danger ? 'btn-danger' : 'btn-primary'}" data-action="confirm-modal-yes">
        ${escapeHtml(modal.confirmLabel || 'Confirmar')}
      </button>
    </div>
  `;
}

function closeConfirmModal(accepted = false) {
  const resolver = uiState.confirmModal.resolve;
  uiState.confirmModal = {
    open: false,
    kicker: 'CONFIRMAÇÃO',
    title: '',
    message: '',
    confirmLabel: 'Confirmar',
    danger: true,
    resolve: null
  };
  renderConfirmModal();
  if (typeof resolver === 'function') {
    resolver(accepted);
  }
}

function openConfirmModal({ kicker = 'CONFIRMAÇÃO', title, message, confirmLabel = 'Confirmar', danger = true }) {
  if (uiState.confirmModal.open && typeof uiState.confirmModal.resolve === 'function') {
    uiState.confirmModal.resolve(false);
  }
  return new Promise((resolve) => {
    uiState.confirmModal = {
      open: true,
      kicker,
      title,
      message,
      confirmLabel,
      danger,
      resolve
    };
    renderConfirmModal();
  });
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
  renderProfileModal();
  renderAdminPinModal();
  renderConfirmModal();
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
  uiState.visionPhotos[slotIdx] = null;
  uiState.visionCompressingSlot = slotIdx;
  uiState.visionError = '';
  renderActiveTab();

  try {
    const compressed = await compressImageForVision(file, {
      maxDimension: 1280,
      quality: 0.78
    });
    uiState.visionPhotos[slotIdx] = compressed;
  } catch (err) {
    uiState.visionError = err?.message || 'Não foi possível preparar a imagem selecionada.';
    showToast(uiState.visionError);
  } finally {
    uiState.visionCompressingSlot = null;
    renderActiveTab();
  }
}

function clearVisionPhoto(slotIdx) {
  const prev = uiState.visionPhotos[slotIdx];
  if (prev?.url) {
    URL.revokeObjectURL(prev.url);
  }
  if (prev) {
    prev.base64Data = '';
  }
  uiState.visionPhotos[slotIdx] = null;
  uiState.visionError = '';
  renderActiveTab();
}

function clearAllVisionPhotos() {
  for (let i = 0; i < uiState.visionPhotos.length; i += 1) {
    const prev = uiState.visionPhotos[i];
    if (prev?.url) {
      URL.revokeObjectURL(prev.url);
    }
    if (prev) {
      prev.base64Data = '';
    }
    uiState.visionPhotos[i] = null;
  }
}

function formatTechnicalVisionError(err) {
  if (!err || typeof err !== 'object') return '';
  const statusPart = err.upstreamStatus
    ? `HTTP ${err.upstreamStatus}`
    : (err.httpStatus ? `HTTP ${err.httpStatus}` : (err.code ? `Código ${err.code}` : ''));
  const modelPart = Array.isArray(err.attemptedModels) && err.attemptedModels.length > 1
    ? `modelos tentados: ${err.attemptedModels.join(', ')}`
    : (err.model ? `modelo ${err.model}` : '');
  const header = [statusPart, modelPart ? `(${modelPart})` : ''].filter(Boolean).join(' ');
  const msg = err.upstreamMessage ? String(err.upstreamMessage).trim() : '';

  if (!header && !msg) return '';
  if (header && msg) return `Detalhe técnico: ${header} — ${msg}`;
  return `Detalhe técnico: ${header || msg}`;
}

async function runGeminiVisionAnalysis() {
  if (uiState.visionAnalyzing) return;
  if (uiState.demoMode) {
    showToast('Desative o Modo Demo para usar a leitura por IA no campeonato oficial.');
    return;
  }

  const photos = uiState.visionPhotos.filter(Boolean);
  const payloadImages = photos.map((p) => ({
    name: p.name,
    mimeType: p.mimeType,
    sizeBytes: p.sizeBytes,
    width: p.width,
    height: p.height,
    base64Data: p.base64Data
  }));

  try {
    validateVisionUploadDescriptor(
      {
        roundId: uiState.submitRoundId,
        captureScope: uiState.submitCaptureScope,
        images: payloadImages
      },
      { requireImageData: true }
    );
  } catch (err) {
    uiState.visionError = err.message || 'Revise as fotos selecionadas antes de enviar.';
    uiState.visionErrorDetail = '';
    renderActiveTab();
    return;
  }

  uiState.visionAnalyzing = true;
  uiState.visionError = '';
  uiState.visionErrorDetail = '';
  renderActiveTab();

  try {
    const data = getActiveData();
    const res = await client.prepareVisionUpload({
      championshipId: data.activeChampionship?.id,
      roundId: uiState.submitRoundId,
      captureScope: uiState.submitCaptureScope,
      images: payloadImages
    });

    const vision = res?.vision;
    if (!vision || !Array.isArray(vision.conferenceGrid) || vision.conferenceGrid.length !== 20) {
      throw new Error('O servidor retornou uma resposta incompleta da leitura por IA. Tente novamente.');
    }

    uiState.manualSessionMode = vision.captureScope === 'QUALIFYING' ? 'QUALIFYING_ONLY' : 'FULL';
    uiState.manualRows = vision.conferenceGrid.map((row, idx) => ({
      driverId: row.driverId,
      qualifyingPosition: row.qualifyingPosition ?? '',
      finishPosition: idx + 1,
      status: row.status || 'FINISHED',
      fastestLap: Boolean(row.fastestLap),
      aiExtracted: Boolean(row.aiExtracted),
      confidence: typeof row.confidence === 'number' ? row.confidence : 1,
      deduplicated: Boolean(row.deduplicated),
      needsReview: Boolean(row.needsReview),
      notes: row.notes || '',
      warningMessages: Array.isArray(row.warningMessages) ? [...row.warningMessages] : []
    }));

    uiState.visionSummary = {
      model: vision.model || 'gemini-2.5-flash',
      extractedCount: vision.extractedCount || 0,
      generalNotes: vision.generalNotes || '',
      warnings: Array.isArray(vision.warnings) ? vision.warnings : []
    };

    uiState.manualEditorOpen = true;
    renderActiveTab();

    const confCard = document.getElementById('conferenceSectionCard');
    if (confCard) {
      confCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    showToast(
      vision.warnings?.length
        ? 'IA preencheu a grade! Revise os itens destacados antes de salvar.'
        : 'Leitura concluída! Confira a grade e salve o resultado oficial.'
    );
  } catch (err) {
    uiState.visionError =
      err?.message || 'Não foi possível analisar as imagens agora. Tente novamente ou preencha a grade manualmente.';
    uiState.visionErrorDetail = formatTechnicalVisionError(err);
    renderActiveTab();
  } finally {
    uiState.visionAnalyzing = false;
    renderActiveTab();
  }
}

async function executeBackendMutation(
  type,
  data,
  successMsg,
  { requiresAdmin = false, adminReason = '' } = {}
) {
  if (uiState.demoMode) {
    showToast('Desative o Modo Demo para gravar alterações no campeonato oficial.');
    return false;
  }

  if (requiresAdmin && !isAdminUnlocked()) {
    const unlocked = await ensureAdminAccess(
      adminReason || 'Informe o PIN de organizador para executar esta ação.'
    );
    if (!unlocked) return false;
  }

  try {
    await client.sendCommand(type, data, { requiresAdmin });
    if (successMsg) showToast(successMsg);
    return true;
  } catch (err) {
    if (err?.code === 'ADMIN_PIN_REQUIRED' || err?.code === 'ADMIN_PIN_INVALID') {
      clearStoredAdminPin();
      renderHeader();
      const reUnlocked = await requestAdminPin(
        adminReason || 'Informe o PIN de organizador para confirmar esta ação.',
        err.code === 'ADMIN_PIN_INVALID' ? err.message : ''
      );
      if (!reUnlocked) return false;
      try {
        await client.sendCommand(type, data, { requiresAdmin: true });
        if (successMsg) showToast(successMsg);
        return true;
      } catch (retryErr) {
        showToast(retryErr.message || 'Erro ao salvar alteração.');
        return false;
      }
    }
    showToast(err.message || 'Erro ao salvar alteração.');
    return false;
  }
}

function lockOrganizerMode() {
  clearStoredAdminPin();
  uiState.calendarEditMode = false;
  renderActiveTab();
  showToast('Modo Organizador travado neste dispositivo.');
}

function wireEvents() {
  // Navegação inferior
  document.querySelectorAll('.nav-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  // Botões fixos do cabeçalho e modais
  document.getElementById('openProfileModalBtn').addEventListener('click', () => {
    uiState.profileModalOpen = true;
    renderProfileModal();
  });

  document.getElementById('organizerStatusBtn').addEventListener('click', () => {
    lockOrganizerMode();
  });

  document.getElementById('toggleDemoBtn').addEventListener('click', () => {
    uiState.demoMode = !uiState.demoMode;
    uiState.selectedParticipantId = null;
    uiState.roundDetailModalId = null;
    uiState.visionSummary = null;
    uiState.visionError = '';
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
    uiState.visionSummary = null;
    uiState.visionError = '';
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

  document.getElementById('closeProfileModalBtn').addEventListener('click', () => {
    uiState.profileModalOpen = false;
    renderProfileModal();
  });

  document.getElementById('closeAdminPinModalBtn').addEventListener('click', () => {
    if (!uiState.adminPinModal.busy) {
      closeAdminPinModal(false);
    }
  });

  document.getElementById('closeConfirmModalBtn').addEventListener('click', () => {
    closeConfirmModal(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (uiState.confirmModal.open) {
        closeConfirmModal(false);
      } else if (uiState.adminPinModal.open && !uiState.adminPinModal.busy) {
        closeAdminPinModal(false);
      } else if (uiState.profileModalOpen) {
        uiState.profileModalOpen = false;
        renderProfileModal();
      } else if (uiState.roundDetailModalId) {
        uiState.roundDetailModalId = null;
        renderRoundDetailModal();
      } else if (uiState.leagueModalOpen) {
        uiState.leagueModalOpen = false;
        renderLeagueModal();
      }
    }
  });

  // Delegação central de cliques
  document.addEventListener('click', async (event) => {
    if (event.target.id === 'confirmModalBackdrop') {
      closeConfirmModal(false);
      return;
    }
    if (event.target.id === 'adminPinModalBackdrop') {
      if (!uiState.adminPinModal.busy) closeAdminPinModal(false);
      return;
    }
    if (event.target.id === 'profileModalBackdrop') {
      uiState.profileModalOpen = false;
      renderProfileModal();
      return;
    }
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

    if (event.target.id === 'analyzeVisionBtn' || event.target.closest('#analyzeVisionBtn')) {
      await runGeminiVisionAnalysis();
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    switch (action) {
      case 'open-profile-modal':
        uiState.profileModalOpen = true;
        renderProfileModal();
        break;

      case 'choose-profile-participant': {
        const data = getActiveData();
        const participant = (data.participants || []).find((p) => p.id === actionEl.dataset.participantId);
        if (participant) {
          saveUserProfileParticipant(participant);
          uiState.selectedParticipantId = participant.id;
          uiState.profileModalOpen = false;
          renderActiveTab();
          showToast(`Perfil selecionado: ${participant.name}.`);
        }
        break;
      }

      case 'choose-profile-visitor':
        saveUserProfileVisitor();
        uiState.profileModalOpen = false;
        renderActiveTab();
        showToast('Modo Visitante / Espectador ativado neste dispositivo.');
        break;

      case 'unlock-organizer':
        await ensureAdminAccess('Digite o PIN de organizador para destravar as ações administrativas neste dispositivo.');
        renderActiveTab();
        break;

      case 'lock-organizer':
        lockOrganizerMode();
        break;

      case 'toggle-pin-visibility':
        uiState.adminPinModal.showPin = !uiState.adminPinModal.showPin;
        renderAdminPinModal();
        break;

      case 'cancel-admin-pin':
        if (!uiState.adminPinModal.busy) {
          closeAdminPinModal(false);
        }
        break;

      case 'confirm-modal-yes':
        closeConfirmModal(true);
        break;

      case 'confirm-modal-no':
        closeConfirmModal(false);
        break;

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
        uiState.visionSummary = null;
        uiState.visionError = '';
        syncManualRowsWithRound(true);
        renderActiveTab();
        break;

      case 'disable-demo':
        uiState.demoMode = false;
        uiState.selectedParticipantId = null;
        uiState.visionSummary = null;
        uiState.visionError = '';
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
        uiState.visionSummary = null;
        uiState.visionError = '';
        uiState.manualEditorOpen = true;
        syncManualRowsWithRound(true);
        switchTab('submit');
        break;

      case 'delete-round-result': {
        const data = getActiveData();
        const roundId = actionEl.dataset.roundId;
        const round = data.rounds.find((r) => r.id === roundId);
        const confirmed = await openConfirmModal({
          kicker: 'AÇÃO DO ORGANIZADOR',
          title: 'Excluir resultado oficial?',
          message: `O resultado da Etapa ${round?.roundNumber || ''} (${round?.circuit?.grandPrix || 'Etapa'}) será removido e a classificação será recalculada imediatamente.`,
          confirmLabel: 'Excluir Resultado',
          danger: true
        });
        if (!confirmed) break;
        const deleted = await executeBackendMutation(
          'delete-round-result',
          { championshipId: data.activeChampionship?.id, roundId },
          'Resultado oficial removido da etapa.',
          {
            requiresAdmin: true,
            adminReason: 'Excluir um resultado oficial já registrado exige o PIN de organizador.'
          }
        );
        if (deleted) {
          uiState.roundDetailModalId = null;
          renderActiveTab();
        }
        break;
      }

      case 'toggle-calendar-edit': {
        if (!uiState.calendarEditMode) {
          const allowed = await ensureAdminAccess(
            'Editar, adicionar ou reordenar etapas do calendário exige o PIN de organizador.'
          );
          if (!allowed) break;
        }
        uiState.calendarEditMode = !uiState.calendarEditMode;
        renderCalendarView();
        break;
      }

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
            'Ordem do calendário atualizada.',
            {
              requiresAdmin: true,
              adminReason: 'Reordenar etapas do calendário exige o PIN de organizador.'
            }
          );
        }
        break;
      }

      case 'remove-round': {
        const data = getActiveData();
        const roundId = actionEl.dataset.roundId;
        const round = data.rounds.find((r) => r.id === roundId);
        const confirmed = await openConfirmModal({
          kicker: 'CALENDÁRIO',
          title: 'Remover etapa do calendário?',
          message: `Deseja remover a Etapa ${round?.roundNumber || ''} (${round?.circuit?.grandPrix || 'Pista'}) do calendário?`,
          confirmLabel: 'Remover Etapa',
          danger: true
        });
        if (!confirmed) break;
        await executeBackendMutation(
          'remove-round',
          { championshipId: data.activeChampionship?.id, roundId },
          'Etapa removida do calendário.',
          {
            requiresAdmin: true,
            adminReason: 'Excluir etapas do calendário exige o PIN de organizador.'
          }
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

      case 'move-manual-row': {
        const idx = Number(actionEl.dataset.rowIdx);
        const dir = Number(actionEl.dataset.dir);
        const targetIdx = idx + dir;
        if (idx >= 0 && targetIdx >= 0 && targetIdx < uiState.manualRows.length) {
          const temp = uiState.manualRows[idx];
          uiState.manualRows[idx] = uiState.manualRows[targetIdx];
          uiState.manualRows[targetIdx] = temp;
          uiState.manualRows[idx].finishPosition = idx + 1;
          uiState.manualRows[targetIdx].finishPosition = targetIdx + 1;
          renderSubmitView();
        }
        break;
      }

      case 'dismiss-row-warning': {
        const idx = Number(actionEl.dataset.rowIdx);
        if (uiState.manualRows[idx]) {
          uiState.manualRows[idx].needsReview = false;
          uiState.manualRows[idx].warningMessages = [];
          renderSubmitView();
        }
        break;
      }

      case 'dismiss-all-row-warnings': {
        uiState.manualRows.forEach((r) => {
          r.needsReview = false;
          r.warningMessages = [];
        });
        renderSubmitView();
        break;
      }

      case 'remove-participant': {
        const data = getActiveData();
        const participantId = actionEl.dataset.participantId;
        const participant = data.participants.find((p) => p.id === participantId);
        const confirmed = await openConfirmModal({
          kicker: 'PARTICIPANTES HUMANOS',
          title: 'Liberar vaga do piloto?',
          message: `Deseja desvincular ${participant?.name || 'este participante'} do piloto atual?`,
          confirmLabel: 'Liberar Vaga',
          danger: true
        });
        if (!confirmed) break;
        await executeBackendMutation(
          'remove-participant',
          { championshipId: data.activeChampionship?.id, participantId },
          'Vaga de piloto liberada.',
          {
            requiresAdmin: true,
            adminReason: 'Gerenciar vagas de participantes humanos exige o PIN de organizador.'
          }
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
      uiState.visionError = '';
      uiState.visionSummary = null;
      syncManualRowsWithRound(true);
      renderSubmitView();
      return;
    }

    if (target.id === 'submitScopeSelect') {
      uiState.submitCaptureScope = target.value;
      uiState.visionError = '';
      return;
    }

    if (target.id === 'switchChampionshipSelect') {
      const changed = await executeBackendMutation(
        'select-championship',
        { championshipId: target.value },
        'Campeonato ativo alterado.',
        {
          requiresAdmin: true,
          adminReason: 'Alternar o campeonato ativo exige o PIN de organizador.'
        }
      );
      if (!changed) renderLeagueModal();
      return;
    }

    if (target.dataset.action === 'change-round-date') {
      const data = getActiveData();
      const updated = await executeBackendMutation(
        'update-round',
        {
          championshipId: data.activeChampionship?.id,
          roundId: target.dataset.roundId,
          raceDate: target.value || null
        },
        'Data da etapa atualizada.',
        {
          requiresAdmin: true,
          adminReason: 'Editar etapas do calendário exige o PIN de organizador.'
        }
      );
      if (!updated) renderCalendarView();
      return;
    }

    if (target.dataset.manualField) {
      const idx = Number(target.dataset.rowIdx);
      const field = target.dataset.manualField;
      const row = uiState.manualRows[idx];
      if (!row) return;

      if (field === 'driverId') {
        const newDriverId = target.value;
        // Troca automática caso outro slot já esteja com esse piloto para evitar duplicação
        const otherRow = uiState.manualRows.find((r, i) => i !== idx && r.driverId === newDriverId);
        if (otherRow) {
          otherRow.driverId = row.driverId;
        }
        row.driverId = newDriverId;
        row.needsReview = false;
        row.warningMessages = [];
      } else if (field === 'qualifyingPosition') {
        row.qualifyingPosition = target.value ? Number(target.value) : '';
      } else if (field === 'status') {
        row.status = target.value;
        if (row.status === 'DSQ') row.fastestLap = false;
        row.needsReview = false;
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

    if (form.id === 'adminPinForm') {
      event.preventDefault();
      if (uiState.adminPinModal.busy) return;
      const fd = new FormData(form);
      const pin = String(fd.get('pin') || '').trim();
      if (!pin) {
        uiState.adminPinModal.error = 'Informe o PIN de organizador.';
        renderAdminPinModal();
        return;
      }

      uiState.adminPinModal.busy = true;
      uiState.adminPinModal.error = '';
      renderAdminPinModal();

      try {
        await client.verifyAdminPin(pin);
        setStoredAdminPin(pin);
        closeAdminPinModal(true);
        renderActiveTab();
        showToast('Modo Organizador destravado neste dispositivo.');
      } catch (err) {
        uiState.adminPinModal.busy = false;
        uiState.adminPinModal.error =
          err?.message || 'Não foi possível validar o PIN de organizador.';
        renderAdminPinModal();
      }
      return;
    }

    if (form.id === 'addRoundForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      const added = await executeBackendMutation(
        'add-round',
        {
          championshipId: data.activeChampionship?.id,
          circuitId: fd.get('circuitId'),
          raceDate: fd.get('raceDate') || null
        },
        'Etapa adicionada ao calendário.',
        {
          requiresAdmin: true,
          adminReason: 'Criar etapas no calendário exige o PIN de organizador.'
        }
      );
      if (added) form.reset();
      return;
    }

    if (form.id === 'addParticipantForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      const saved = await executeBackendMutation(
        'upsert-participant',
        {
          championshipId: data.activeChampionship?.id,
          name: fd.get('name'),
          driverId: fd.get('driverId')
        },
        'Participante vinculado ao piloto!',
        {
          requiresAdmin: true,
          adminReason: 'Gerenciar vagas de pilotos humanos exige o PIN de organizador.'
        }
      );
      if (saved) form.reset();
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
        'Dados do campeonato atualizados.',
        {
          requiresAdmin: true,
          adminReason: 'Alterar configurações do campeonato exige o PIN de organizador.'
        }
      );
      return;
    }

    if (form.id === 'createChampionshipForm') {
      event.preventDefault();
      const fd = new FormData(form);
      const created = await executeBackendMutation(
        'create-championship',
        {
          name: fd.get('name'),
          season: Number(fd.get('season') || 2025)
        },
        'Novo campeonato criado!',
        {
          requiresAdmin: true,
          adminReason: 'Criar um novo campeonato exige o PIN de organizador.'
        }
      );
      if (created) form.reset();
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
        renderLeagueModal();
      } catch (err) {
        showToast(err.message || 'Endereço de servidor inválido.');
      }
      return;
    }

    if (form.id === 'manualResultForm') {
      event.preventDefault();
      const data = getActiveData();
      const targetRound = data.rounds.find((r) => r.id === uiState.submitRoundId) || null;
      const overwritingConfirmed = isOverwritingConfirmedSession(targetRound, uiState.manualSessionMode);

      const positionsPayload = uiState.manualRows.map((r, idx) => ({
        driverId: r.driverId,
        qualifyingPosition:
          uiState.manualSessionMode === 'QUALIFYING_ONLY'
            ? idx + 1
            : (r.qualifyingPosition === '' || r.qualifyingPosition === null ? null : Number(r.qualifyingPosition)),
        finishPosition: idx + 1,
        status: uiState.manualSessionMode === 'QUALIFYING_ONLY' ? 'FINISHED' : r.status,
        fastestLap: uiState.manualSessionMode === 'QUALIFYING_ONLY' ? false : Boolean(r.fastestLap)
      }));

      const saved = await executeBackendMutation(
        'save-round-result',
        {
          championshipId: data.activeChampionship?.id,
          roundId: uiState.submitRoundId,
          sessionMode: uiState.manualSessionMode,
          submittedBy: getEffectiveActorName(data.participants, data.drivers),
          positions: positionsPayload
        },
        uiState.manualSessionMode === 'QUALIFYING_ONLY'
          ? 'Grid de largada confirmado e sincronizado!'
          : 'Resultado oficial confirmado! Classificação e estatísticas recalculadas em tempo real.',
        {
          requiresAdmin: overwritingConfirmed,
          adminReason: 'Esta etapa já possui resultado confirmado. Sobrescrever resultados oficiais exige o PIN de organizador.'
        }
      );

      if (saved) {
        clearAllVisionPhotos();
        uiState.visionSummary = null;
        uiState.visionError = '';
        renderSubmitView();
      }
    }
  });
}

// Ponte nativa para o botão Voltar do Android (Capacitor MainActivity)
window.F125Navigation = {
  back() {
    if (uiState.confirmModal.open) {
      closeConfirmModal(false);
      return true;
    }
    if (uiState.adminPinModal.open) {
      if (!uiState.adminPinModal.busy) closeAdminPinModal(false);
      return true;
    }
    if (uiState.profileModalOpen) {
      uiState.profileModalOpen = false;
      renderProfileModal();
      return true;
    }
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

client.subscribe(({ state, event }) => {
  if (event?.type === 'round-result-saved') {
    syncManualRowsWithRound(true);
  }
  if (
    !uiState.demoMode &&
    !uiState.profileAutoPrompted &&
    state &&
    Array.isArray(state.participants) &&
    state.participants.length > 0 &&
    !uiState.leagueModalOpen &&
    !uiState.adminPinModal.open
  ) {
    const profile = resolveActiveUserProfile(state.participants, state.drivers || []);
    if (profile.mode === 'unset') {
      uiState.profileAutoPrompted = true;
      uiState.profileModalOpen = true;
    }
  }
  renderActiveTab();
});

wireEvents();
renderActiveTab();
client.connect();
