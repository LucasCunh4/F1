// F1 25 Campeonato — Aplicação principal (Etapa 4)
// Fluxo direto: Entrada -> Criar / Entrar por código ou link -> Campeonato (Início, Calendário, Estatísticas, Resultado).

import { TEAMS_2025, DRIVERS_2025, enrichDriverWithTeam, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import {
  CIRCUITS_CATALOG,
  OFFICIAL_SEASON_24_IDS,
  CIRCUITS_BY_ID,
  getCircuitShortCode
} from '../../shared/circuits.mjs';
import {
  RACE_STATUSES,
  calculateDriverRacePoints,
  computeParticipantStatistics
} from '../../shared/scoring.mjs';
import {
  MAX_VISION_IMAGES,
  validateVisionUploadDescriptor
} from '../../shared/vision-contract.mjs';
import {
  extractChampionshipCode,
  buildInviteUrl,
  getActiveChampionshipCode,
  setActiveChampionshipCode,
  clearActiveChampionshipCode,
  getSavedSessionForCode,
  saveSessionForCode,
  removeSessionForCode,
  getRecentChampionships,
  resolveActiveUserProfile,
  getEffectiveActorName
} from './config.mjs';
import { createRealtimeClient } from './connection.mjs';
import { renderPositionDistributionSvg, renderPerformanceEvolutionSvg } from './charts.mjs';
import { compressImageForVision } from './image-utils.mjs';

const DRIVERS_ENRICHED = DRIVERS_2025.map((d) => enrichDriverWithTeam(d, TEAMS_BY_ID));

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateBr(isoDate) {
  if (!isoDate) return '';
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatRoundStatus(status) {
  if (status === 'COMPLETED') return { label: 'Realizada', cls: 'status-completed' };
  if (status === 'NEXT') return { label: 'Próxima', cls: 'status-next' };
  return { label: 'Futura', cls: 'status-upcoming' };
}

function getCircuitLabel(circuit) {
  if (!circuit) return 'Pista';
  return circuit.shortName || circuit.grandPrix || circuit.name || 'Pista';
}

function getDisplayDriverLabel(driverId, driversMap, participantsByDriver) {
  const driver = driversMap[driverId];
  const participant = participantsByDriver[driverId];
  if (participant) {
    const humanName = participant.photoName || participant.name;
    return `🇧🇷 ${humanName} (${driver?.teamName || 'Equipe'})`;
  }
  return driver ? `${driver.flag || ''} ${driver.name} (${driver.teamName})`.trim() : driverId;
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function shuffleArrayFisherYates(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const client = createRealtimeClient();

const uiState = {
  screen: 'entry', // 'entry' | 'create' | 'join' | 'championship'
  activeTab: 'home', // 'home' | 'calendar' | 'stats' | 'submit'
  standingsTab: 'DRIVERS', // 'DRIVERS' | 'CONSTRUCTORS'
  statsSubTab: 'pilot', // 'pilot' | 'general'
  calendarEditMode: false,
  selectedParticipantId: null,
  selectedCircuitFilterId: '',
  evolutionChartMode: 'points', // 'points' | 'position'

  // Modais
  inviteModalOpen: false,
  menuModalOpen: false,
  roundDetailModalId: null,
  confirmModal: {
    open: false,
    kicker: 'CONFIRMAÇÃO',
    title: '',
    message: '',
    confirmLabel: 'Confirmar',
    danger: true,
    resolve: null
  },

  // Fluxo Criar Campeonato (2 passos)
  createFlow: {
    step: 1, // 1: Pistas e regras | 2: Seu assento
    name: '',
    fastestLapPointEnabled: true,
    selectedCircuitIds: [...OFFICIAL_SEASON_24_IDS],
    trackPickerExpanded: false,
    driverId: '',
    photoName: '',
    submitting: false,
    error: ''
  },

  // Fluxo Entrar em Campeonato (código/link -> seleção de assento)
  joinFlow: {
    codeInput: '',
    loading: false,
    error: '',
    snapshot: null, // Snapshot carregado do campeonato alvo
    selectedDriverId: '',
    photoName: '',
    submitting: false
  },

  // Aba 4: Enviar resultado (apenas Corrida, detecção automática de pista e volta mais rápida)
  submitRoundId: '',
  detectedRoundAuto: false,
  detectedTrackName: '',
  showRoundSelectorOverride: false,
  fastestLapDriverId: '',
  fastestLapTime: '',
  fastestLapAlertType: '', // '' | 'MISSING_BOTH' | 'MISSING_TIME'
  visionPhotos: [], // até 2 itens: [{ url, base64Data, name, mimeType, sizeBytes, width, height }]
  visionCompressing: false,
  visionAnalyzing: false,
  visionError: '',
  visionErrorDetail: '',
  visionSummary: null,
  manualEditorOpen: false,
  manualRows: []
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
  }, 3400);
}

function getActiveData() {
  return client.current.state || null;
}

function getActiveCode() {
  return client.current.code || getActiveChampionshipCode();
}

function getUserProfile(data = getActiveData()) {
  if (!data) return { mode: 'unset', participant: null, driver: null };
  return resolveActiveUserProfile(getActiveCode(), data.participants || [], data.drivers || []);
}

function getMyParticipantId(data = getActiveData()) {
  const p = getUserProfile(data);
  return p.mode === 'participant' ? p.participant?.id || null : null;
}

function getMyDriverId(data = getActiveData()) {
  const p = getUserProfile(data);
  return p.mode === 'participant' ? p.participant?.driverId || null : null;
}

function getMyTeamId(data = getActiveData()) {
  const p = getUserProfile(data);
  return p.mode === 'participant' ? p.driver?.teamId || null : null;
}

function updateBrowserUrlCode(code) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set('code', code);
    else url.searchParams.delete('code');
    window.history.replaceState({}, '', url.toString());
  } catch {}
}

function buildDefaultManualRows(data, roundId) {
  if (!data) return [];
  const round = data.rounds.find((r) => r.id === roundId) || null;
  if (round?.result?.positions?.length === 20) {
    return [...round.result.positions]
      .sort((a, b) => a.finishPosition - b.finishPosition)
      .map((pos) => ({
        driverId: pos.driverId,
        finishPosition: pos.finishPosition,
        status: pos.status || 'FINISHED',
        fastestLap: pos.status === 'DSQ' ? false : Boolean(pos.fastestLap),
        bestLapTime: pos.isParticipant ? (pos.bestLapTime || (pos.fastestLap ? (pos.fastestLapTime || '') : '')) : ''
      }));
  }
  return data.drivers.map((d, idx) => ({
    driverId: d.id,
    finishPosition: idx + 1,
    status: 'FINISHED',
    fastestLap: false,
    bestLapTime: ''
  }));
}

function syncManualRowsWithRound(forceReset = false) {
  const data = getActiveData();
  if (!data) return;
  const hasVisionDraft = Boolean(uiState.visionSummary);

  if (uiState.submitRoundId && !data.rounds.some((r) => r.id === uiState.submitRoundId)) {
    uiState.submitRoundId = '';
    uiState.detectedRoundAuto = false;
  }

  if (!uiState.submitRoundId && !hasVisionDraft) {
    const preferred =
      data.rounds.find((r) => r.status === 'NEXT') ||
      data.rounds[0] ||
      null;
    uiState.submitRoundId = preferred ? preferred.id : '';
    forceReset = true;
  }

  if ((forceReset && !hasVisionDraft) || uiState.manualRows.length !== 20) {
    uiState.manualRows = buildDefaultManualRows(data, uiState.submitRoundId);
    if (!hasVisionDraft) {
      const round = data.rounds.find((r) => r.id === uiState.submitRoundId) || null;
      const flEntry = round?.result?.positions?.find((p) => p.fastestLap && p.status !== 'DSQ') || null;
      uiState.fastestLapDriverId = flEntry?.driverId || '';
      uiState.fastestLapTime = flEntry?.fastestLapTime || '';
      uiState.fastestLapAlertType = '';
    }
  }
}

function isOverwritingConfirmedRace(round) {
  return Boolean(round?.result?.processingStatus === 'CONFIRMED');
}

/* ==========================================================================
   FLUXOS DE ONBOARDING: ENTRADA, CRIAR E ENTRAR POR CÓDIGO/LINK
   ========================================================================== */
function renderEntryScreen() {
  const recents = getRecentChampionships(3);
  return `
    <div class="onboarding-wrap entry-wrap">
      <div class="entry-hero">
        <div class="f1-mark f1-mark-lg" aria-hidden="true">
          <span class="f1-mark-stripe"></span>
          <span class="f1-mark-text">F1<span>25</span></span>
        </div>
        <h1 class="entry-title">F1 25 Campeonato</h1>
        <p class="entry-sub">Tabela em tempo real, calendário e leitura de resultados por foto.</p>
      </div>

      <div class="entry-actions">
        <button type="button" class="btn btn-primary btn-xl" data-action="go-create">
          Criar campeonato
        </button>
        <button type="button" class="btn btn-secondary btn-xl" data-action="go-join">
          Entrar em um campeonato
        </button>
      </div>

      ${recents.length > 0 ? `
        <div class="recent-leagues-block">
          <span class="section-kicker">CONTINUAR DE ONDE PAROU</span>
          <div class="recent-leagues-list">
            ${recents.map((item) => `
              <button type="button" class="recent-league-btn" data-action="resume-championship" data-code="${escapeHtml(item.code)}">
                <div class="recent-league-main">
                  <strong>${escapeHtml(item.name || 'Campeonato F1 25')}</strong>
                  <span class="recent-league-meta">
                    #${escapeHtml(item.code)}${item.photoName ? ` · 🇧🇷 ${escapeHtml(item.photoName)}` : ' · Visitante'}
                  </span>
                </div>
                <span class="recent-arrow">→</span>
              </button>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderCreateScreen() {
  const cf = uiState.createFlow;
  const selectedSet = new Set(cf.selectedCircuitIds);
  const standardTracks = CIRCUITS_CATALOG.filter((c) => !c.isInverted);
  const invertedTracks = CIRCUITS_CATALOG.filter((c) => c.isInverted);

  const stepHeader = `
    <div class="flow-topbar">
      <button type="button" class="btn btn-xs btn-ghost" data-action="${cf.step === 1 ? 'back-to-entry' : 'create-prev-step'}">
        ← Voltar
      </button>
      <div class="step-pills">
        <span class="step-pill ${cf.step === 1 ? 'active' : 'done'}">1. Pistas</span>
        <span class="step-pill ${cf.step === 2 ? 'active' : ''}">2. Seu assento</span>
      </div>
    </div>
  `;

  if (cf.step === 1) {
    return `
      <div class="onboarding-wrap flow-wrap">
        ${stepHeader}
        <h2 class="flow-title">Monte o calendário</h2>

        <div class="card">
          <div class="field-group" style="margin-bottom:12px">
            <label class="field-label" for="createChampNameInput">Nome do campeonato (opcional)</label>
            <input
              id="createChampNameInput"
              type="text"
              maxlength="64"
              class="input-control"
              placeholder="Campeonato F1 25"
              value="${escapeHtml(cf.name)}"
            >
          </div>

          <div class="fl-toggle-row" style="margin-bottom:0">
            <div class="fl-toggle-info">
              <div class="fl-toggle-title">Volta Mais Rápida (+1 pt)</div>
              <div class="fl-toggle-sub">Ponto extra para melhor volta no Top 10</div>
            </div>
            <div class="fl-toggle-control">
              <span class="fl-toggle-state ${cf.fastestLapPointEnabled ? 'on' : ''}">
                ${cf.fastestLapPointEnabled ? 'Ligado' : 'Desligado'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked="${cf.fastestLapPointEnabled ? 'true' : 'false'}"
                aria-label="Ponto extra para Volta Mais Rápida"
                class="toggle-switch ${cf.fastestLapPointEnabled ? 'on' : ''}"
                data-action="create-toggle-fl"
              >
                <span class="toggle-thumb"></span>
              </button>
            </div>
          </div>
        </div>

        <div class="card">
          <button
            type="button"
            class="collapsible-card-header"
            data-action="create-toggle-track-picker"
            aria-expanded="${cf.trackPickerExpanded ? 'true' : 'false'}"
            aria-controls="createTrackPickerBody"
          >
            <span class="collapsible-header-main">
              <span class="card-subtitle">Selecionar pistas</span>
              <span class="collapsible-counter tabular">• ${cf.selectedCircuitIds.length}/${CIRCUITS_CATALOG.length}</span>
            </span>
            <span class="collapsible-chevron-wrap">
              <span>${cf.trackPickerExpanded ? 'Minimizar' : 'Expandir'}</span>
              <span class="collapsible-chevron" aria-hidden="true">${cf.trackPickerExpanded ? '▴' : '▾'}</span>
            </span>
          </button>

          <div class="quick-preset-row" style="margin-top:10px">
            <button type="button" class="btn btn-xs btn-secondary" data-action="create-preset-24">Temporada oficial (24)</button>
            <button type="button" class="btn btn-xs btn-secondary" data-action="create-preset-27">Todas (27)</button>
            <button type="button" class="btn btn-xs btn-ghost" data-action="create-clear-tracks">Limpar</button>
          </div>

          ${cf.trackPickerExpanded ? `
            <div id="createTrackPickerBody" class="collapsible-card-body">
              <h3 class="card-subtitle" style="margin-bottom:10px">Pistas oficiais F1 25 (24)</h3>
              <div class="track-picker-grid">
                ${standardTracks.map((c) => {
                  const active = selectedSet.has(c.id);
                  return `
                    <button type="button" class="track-chip-btn ${active ? 'selected' : ''}" data-action="create-toggle-track" data-circuit-id="${escapeHtml(c.id)}">
                      <span class="track-flag">${escapeHtml(c.flag)}</span>
                      <span class="track-chip-label">${escapeHtml(c.shortName)}</span>
                      <span class="track-check">${active ? '✓' : '+'}</span>
                    </button>
                  `;
                }).join('')}
              </div>

              <h3 class="card-subtitle" style="margin:14px 0 10px">Pistas invertidas oficiais (3)</h3>
              <div class="track-picker-grid">
                ${invertedTracks.map((c) => {
                  const active = selectedSet.has(c.id);
                  return `
                    <button type="button" class="track-chip-btn ${active ? 'selected' : ''}" data-action="create-toggle-track" data-circuit-id="${escapeHtml(c.id)}">
                      <span class="track-flag">${escapeHtml(c.flag)}</span>
                      <span class="track-chip-label">${escapeHtml(c.shortName)}</span>
                      <span class="track-check">${active ? '✓' : '+'}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}
        </div>

        <div class="card">
          <div class="card-row-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap">
            <h3 class="card-subtitle">Ordem selecionada (${cf.selectedCircuitIds.length})</h3>
            <button
              type="button"
              class="btn btn-xs btn-secondary randomize-order-btn"
              data-action="create-randomize-tracks"
              ${cf.selectedCircuitIds.length < 2 ? 'disabled' : ''}
            >
              🔀 Randomizar ordem
            </button>
          </div>
          ${cf.selectedCircuitIds.length > 0 ? `
            <div class="selected-tracks-list">
              ${cf.selectedCircuitIds.map((cId, idx) => {
                const c = CIRCUITS_BY_ID[cId];
                if (!c) return '';
                return `
                  <div class="selected-track-row">
                    <span class="track-order-num tabular">${String(idx + 1).padStart(2, '0')}</span>
                    <span class="track-flag">${escapeHtml(c.flag)}</span>
                    <span class="track-name-text">
                      ${escapeHtml(c.shortName)}
                      ${c.isInverted ? `<span class="inverted-chip">INVERTIDA</span>` : ''}
                    </span>
                    <div class="row-move-btns">
                      <button type="button" class="row-move-btn" data-action="create-move-track" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
                      <button type="button" class="row-move-btn" data-action="create-move-track" data-idx="${idx}" data-dir="1" ${idx === cf.selectedCircuitIds.length - 1 ? 'disabled' : ''} aria-label="Descer">↓</button>
                      <button type="button" class="row-move-btn row-remove-btn" data-action="create-remove-track" data-idx="${idx}" aria-label="Remover">✕</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : `
            <div class="inline-empty">Selecione ao menos 1 pista acima.</div>
          `}
        </div>

        <div class="flow-footer-sticky">
          <button
            type="button"
            class="btn btn-primary btn-lg"
            style="width:100%"
            data-action="create-next-step"
            ${cf.selectedCircuitIds.length === 0 ? 'disabled' : ''}
          >
            Próximo: Escolher assento (${cf.selectedCircuitIds.length}) →
          </button>
        </div>
      </div>
    `;
  }

  // Passo 2: Seu assento no grid
  return `
    <div class="onboarding-wrap flow-wrap">
      ${stepHeader}
      <h2 class="flow-title">Escolha seu assento no grid</h2>

      <form id="createFinishForm">
        <div class="card">
          <div class="seat-grid">
            ${DRIVERS_ENRICHED.map((d) => {
              const isSelected = cf.driverId === d.id;
              return `
                <button
                  type="button"
                  class="seat-card ${isSelected ? 'selected' : ''}"
                  style="--team-color:${escapeHtml(d.teamColor)}"
                  data-action="create-select-driver"
                  data-driver-id="${escapeHtml(d.id)}"
                >
                  <span class="seat-bar"></span>
                  <div class="seat-info">
                    <div class="seat-driver">${escapeHtml(d.flag)} ${escapeHtml(d.name)}</div>
                    <div class="seat-team">${escapeHtml(d.teamName)} · #${d.carNumber}</div>
                  </div>
                  ${isSelected ? `<span class="me-badge">SEU</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="card">
          <div class="field-group">
            <label class="field-label" for="createPhotoNameInput">Nome exato nas fotos *</label>
            <input
              id="createPhotoNameInput"
              name="photoName"
              type="text"
              maxlength="40"
              class="input-control"
              placeholder="Ex.: LucasF1_25 (igual aparece no jogo)"
              value="${escapeHtml(cf.photoName)}"
              ${cf.submitting ? 'disabled' : ''}
              required
            >
          </div>
          ${cf.error ? `<div class="modal-alert-error" role="alert">${escapeHtml(cf.error)}</div>` : ''}
        </div>

        <div class="flow-footer-sticky">
          <button
            type="submit"
            class="btn btn-primary btn-lg"
            style="width:100%"
            ${!cf.driverId || !cf.photoName.trim() || cf.submitting ? 'disabled' : ''}
          >
            ${cf.submitting ? 'Criando campeonato...' : 'Criar campeonato'}
          </button>
        </div>
      </form>
    </div>
  `;
}

function renderJoinScreen() {
  const jf = uiState.joinFlow;

  if (!jf.snapshot) {
    return `
      <div class="onboarding-wrap flow-wrap-narrow">
        <div class="flow-topbar">
          <button type="button" class="btn btn-xs btn-ghost" data-action="back-to-entry">← Voltar</button>
        </div>
        <h2 class="flow-title">Entrar em um campeonato</h2>

        <form id="joinCodeForm" class="card">
          <div class="field-group">
            <label class="field-label" for="joinCodeInput">Código ou link de convite</label>
            <input
              id="joinCodeInput"
              name="codeInput"
              type="text"
              autocomplete="off"
              spellcheck="false"
              class="input-control code-input-big"
              placeholder="Ex.: A7K9P2 ou cole o link"
              value="${escapeHtml(jf.codeInput)}"
              ${jf.loading ? 'disabled' : ''}
              required
            >
          </div>
          ${jf.error ? `<div class="modal-alert-error" role="alert">${escapeHtml(jf.error)}</div>` : ''}
          <div style="margin-top:14px">
            <button type="submit" class="btn btn-primary btn-lg" style="width:100%" ${jf.loading ? 'disabled' : ''}>
              ${jf.loading ? 'Buscando liga...' : 'Continuar →'}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  // Campeonato encontrado -> Seleção de assento
  const snap = jf.snapshot;
  const occupiedByDriver = new Map((snap.participants || []).map((p) => [p.driverId, p]));
  const drivers = snap.drivers || DRIVERS_ENRICHED;

  return `
    <div class="onboarding-wrap flow-wrap">
      <div class="flow-topbar">
        <button type="button" class="btn btn-xs btn-ghost" data-action="join-reset-code">← Outro código</button>
        <span class="code-chip">#${escapeHtml(snap.code)}</span>
      </div>

      <div style="margin-bottom:14px">
        <h2 class="flow-title" style="margin-bottom:2px">${escapeHtml(snap.activeChampionship?.name || 'Campeonato F1 25')}</h2>
        <div style="font-size:0.84rem;color:var(--text-secondary)">
          Escolha seu assento livre · ${(snap.rounds || []).length} etapa(s)
        </div>
      </div>

      <form id="joinSeatForm">
        <div class="card">
          <div class="seat-grid">
            ${drivers.map((d) => {
              const holder = occupiedByDriver.get(d.id) || null;
              const isSelected = !holder && jf.selectedDriverId === d.id;
              if (holder) {
                return `
                  <button
                    type="button"
                    class="seat-card occupied"
                    style="--team-color:${escapeHtml(d.teamColor)}"
                    data-action="join-reclaim-seat"
                    data-participant-id="${escapeHtml(holder.id)}"
                  >
                    <span class="seat-bar"></span>
                    <div class="seat-info">
                      <div class="seat-driver">🇧🇷 ${escapeHtml(holder.photoName || holder.name)}</div>
                      <div class="seat-team">${escapeHtml(d.teamName)}</div>
                    </div>
                    <span class="occupied-chip">OCUPADO</span>
                  </button>
                `;
              }
              return `
                <button
                  type="button"
                  class="seat-card ${isSelected ? 'selected' : ''}"
                  style="--team-color:${escapeHtml(d.teamColor)}"
                  data-action="join-select-driver"
                  data-driver-id="${escapeHtml(d.id)}"
                >
                  <span class="seat-bar"></span>
                  <div class="seat-info">
                    <div class="seat-driver">${escapeHtml(d.flag)} ${escapeHtml(d.name)}</div>
                    <div class="seat-team">${escapeHtml(d.teamName)} · #${d.carNumber}</div>
                  </div>
                  ${isSelected ? `<span class="me-badge">LIVRE</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="card">
          <div class="field-group">
            <label class="field-label" for="joinPhotoNameInput">Nome exato nas fotos *</label>
            <input
              id="joinPhotoNameInput"
              name="photoName"
              type="text"
              maxlength="40"
              class="input-control"
              placeholder="Ex.: JoaoF1 (igual aparece no jogo)"
              value="${escapeHtml(jf.photoName)}"
              ${jf.submitting ? 'disabled' : ''}
              required
            >
          </div>
          ${jf.error ? `<div class="modal-alert-error" role="alert">${escapeHtml(jf.error)}</div>` : ''}
        </div>

        <div class="flow-footer-sticky" style="display:flex;flex-direction:column;gap:8px">
          <button
            type="submit"
            class="btn btn-primary btn-lg"
            style="width:100%"
            ${!jf.selectedDriverId || !jf.photoName.trim() || jf.submitting ? 'disabled' : ''}
          >
            ${jf.submitting ? 'Entrando...' : 'Entrar no campeonato'}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" style="width:100%" data-action="join-as-visitor" ${jf.submitting ? 'disabled' : ''}>
            Apenas acompanhar (Visitante)
          </button>
        </div>
      </form>
    </div>
  `;
}

/* ==========================================================================
   CABEÇALHO DO CAMPEONATO ATIVO
   ========================================================================== */
function renderHeader() {
  const data = getActiveData();
  const conn = client.current;
  const code = data?.code || getActiveCode();
  const champ = data?.activeChampionship;
  const profile = getUserProfile(data);

  document.getElementById('headerChampionshipName').textContent =
    champ?.name || 'Campeonato F1 25';
  document.getElementById('headerCodeText').textContent = code || '------';

  const profileDot = document.getElementById('headerProfileDot');
  const profileLabel = document.getElementById('headerProfileLabel');
  if (profile.mode === 'participant' && profile.participant) {
    profileDot.classList.remove('hidden');
    profileDot.style.setProperty('--profile-color', profile.driver?.teamColor || '#00D2BE');
    profileLabel.textContent = `🇧🇷 ${profile.participant.photoName || profile.participant.name}`;
  } else {
    profileDot.classList.add('hidden');
    profileLabel.textContent = 'Visitante';
  }

  const syncPill = document.getElementById('syncStatusPill');
  const syncText = document.getElementById('syncStatusText');
  syncPill.className = 'sync-pill';

  if (conn.status === 'connected') {
    syncPill.classList.add('sync-live');
    const peers = data?.connectedClients || 1;
    syncText.textContent = peers > 1 ? `AO VIVO · ${peers}` : 'AO VIVO';
  } else if (conn.status === 'http-ready') {
    syncPill.classList.add('sync-live');
    syncText.textContent = 'ONLINE';
  } else if (conn.status === 'connecting' || conn.status === 'reconnecting') {
    syncPill.classList.add('sync-connecting');
    syncText.textContent = 'CONECTANDO';
  } else {
    syncPill.classList.add('sync-offline');
    syncText.textContent = 'OFFLINE';
  }
}

/* ==========================================================================
   1. INÍCIO (ENXUTO: PRÓXIMA PISTA, ÚLTIMA PISTA + PÓDIO/POSIÇÃO, TABELA)
   ========================================================================== */
function renderHomeView() {
  const container = document.getElementById('view-home');
  const data = getActiveData();

  if (!data) {
    const conn = client.current;
    container.innerHTML = `
      <div class="card" style="text-align:center;padding:28px 18px">
        ${conn.status === 'offline' ? `
          <h3 style="margin:0 0 8px">Sem conexão com o servidor</h3>
          <div style="display:flex;justify-content:center;gap:8px;margin-top:12px">
            <button type="button" class="btn btn-sm btn-primary" data-action="retry-connect">Tentar novamente</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="leave-to-entry">Trocar campeonato</button>
          </div>
        ` : `
          <div class="vision-spinner" style="margin:0 auto 10px"></div>
          <div style="color:var(--text-secondary);font-size:0.88rem">Carregando campeonato...</div>
        `}
      </div>
    `;
    return;
  }

  const myDriverId = getMyDriverId(data);
  const myTeamId = getMyTeamId(data);
  const rounds = data.rounds || [];
  const completedRounds = rounds.filter((r) => r.status === 'COMPLETED');
  const nextRound = rounds.find((r) => r.status === 'NEXT') || null;
  const lastRound = completedRounds.length > 0 ? completedRounds[completedRounds.length - 1] : null;

  // 1. Card Próxima Pista
  const nextCardHtml = nextRound
    ? `
      <article class="spotlight-card">
        <div class="spotlight-top">
          <span class="section-kicker">PRÓXIMA PISTA</span>
          <span class="round-status-badge status-next">ETAPA ${nextRound.roundNumber}</span>
        </div>
        <h2 class="spotlight-track">
          <span>${escapeHtml(nextRound.circuit?.flag || '🏁')}</span>
          <span>${escapeHtml(getCircuitLabel(nextRound.circuit))}</span>
        </h2>
        <div class="spotlight-footer">
          <span class="spotlight-meta">${nextRound.raceDate ? escapeHtml(formatDateBr(nextRound.raceDate)) : `${completedRounds.length}/${rounds.length} concluídas`}</span>
          <button type="button" class="btn btn-xs btn-primary" data-action="jump-submit-round" data-round-id="${escapeHtml(nextRound.id)}">
            Enviar resultado
          </button>
        </div>
      </article>
    `
    : `
      <article class="spotlight-card">
        <div class="spotlight-top">
          <span class="section-kicker">PRÓXIMA PISTA</span>
          <span class="round-status-badge status-completed">CONCLUÍDO</span>
        </div>
        <h2 class="spotlight-track">Temporada finalizada</h2>
        <div class="spotlight-footer">
          <span class="spotlight-meta">${completedRounds.length}/${rounds.length} etapas</span>
          <button type="button" class="btn btn-xs btn-secondary" data-action="switch-tab" data-tab="calendar">Calendário</button>
        </div>
      </article>
    `;

  // 2. Card Última Pista (Pódio 1º, 2º, 3º + Sua posição)
  let lastCardHtml = '';
  if (lastRound && lastRound.result) {
    const podium = (lastRound.result.podium || []).slice(0, 3);
    const myRaceEntry = myDriverId
      ? (lastRound.result.positions || []).find((p) => p.driverId === myDriverId) || null
      : null;

    lastCardHtml = `
      <article class="spotlight-card">
        <div class="spotlight-top">
          <span class="section-kicker" style="color:var(--emerald)">ÚLTIMA PISTA</span>
          <span class="round-status-badge status-completed">ETAPA ${lastRound.roundNumber}</span>
        </div>
        <h2 class="spotlight-track">
          <span>${escapeHtml(lastRound.circuit?.flag || '🏁')}</span>
          <span>${escapeHtml(getCircuitLabel(lastRound.circuit))}</span>
        </h2>
        <div class="mini-podium">
          ${podium.map((entry) => {
            const isMe = Boolean(myDriverId && entry.driverId === myDriverId);
            const entryFlag = entry.isParticipant ? '🇧🇷' : (entry.flag || '');
            return `
              <div class="mini-podium-row ${isMe ? 'is-me' : ''}" style="--team-color:${escapeHtml(entry.teamColor)}">
                <span class="pos-badge pos-${entry.finishPosition}">${entry.finishPosition}º</span>
                <span class="mini-podium-stripe"></span>
                <span class="mini-podium-name">${escapeHtml(entryFlag)} ${escapeHtml(entry.displayName || entry.driverName)}</span>
                ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
              </div>
            `;
          }).join('')}
        </div>
        ${myRaceEntry ? `
          <div class="my-last-pos-strip">
            <span>Sua posição</span>
            <strong class="tabular">
              ${myRaceEntry.status === 'FINISHED' ? `P${myRaceEntry.finishPosition}` : escapeHtml(myRaceEntry.status)}
              ${myRaceEntry.totalPoints > 0 ? ` · +${myRaceEntry.totalPoints} pts` : ''}
            </strong>
          </div>
        ` : ''}
        <div class="spotlight-footer">
          <span class="spotlight-meta">${lastRound.result.date ? escapeHtml(formatDateBr(lastRound.result.date)) : ''}</span>
          <button type="button" class="btn btn-xs btn-outline" data-action="open-round-detail" data-round-id="${escapeHtml(lastRound.id)}">
            Ver completo
          </button>
        </div>
      </article>
    `;
  } else {
    lastCardHtml = `
      <article class="spotlight-card spotlight-empty">
        <div class="spotlight-top">
          <span class="section-kicker" style="color:var(--text-muted)">ÚLTIMA PISTA</span>
        </div>
        <div class="spotlight-empty-text">Nenhuma corrida ainda</div>
      </article>
    `;
  }

  // 3. Tabela do Campeonato (Pilotos | Construtores)
  const standings = data.standings || [];
  const constructors = data.constructorStandings || [];

  const tableHtml = uiState.standingsTab === 'CONSTRUCTORS'
    ? `
      <div class="standings-card">
        <div class="standings-header-row constructors-grid">
          <div style="text-align:center">POS</div>
          <div>EQUIPE</div>
          <div style="text-align:right">VIT</div>
          <div style="text-align:right">PÓD</div>
          <div style="text-align:right">PTS</div>
        </div>
        ${constructors.map((team) => {
          const isMyTeam = Boolean(myTeamId && team.teamId === myTeamId);
          const driversText = (team.drivers || [])
            .map((d) => (d.isParticipant ? `🇧🇷 ${d.displayName}` : (d.displayName || d.driverName)))
            .join(' · ');
          return `
            <div class="standings-row constructors-grid ${isMyTeam ? 'is-me' : ''}" style="--team-color:${escapeHtml(team.teamColor)}">
              <div class="st-pos ${team.position <= 3 ? `top-${team.position}` : ''}">${team.position}</div>
              <div class="st-driver-cell">
                <span class="st-team-stripe"></span>
                <div class="st-driver-info">
                  <div class="st-driver-line">
                    <span class="st-driver-name">${escapeHtml(team.teamName)}</span>
                    ${isMyTeam ? `<span class="me-badge">SUA EQUIPE</span>` : ''}
                  </div>
                  <div class="st-subline">${escapeHtml(driversText)}</div>
                </div>
              </div>
              <div class="st-num">${team.wins}</div>
              <div class="st-num">${team.podiums}</div>
              <div style="text-align:right">
                <span class="st-pts-pill">${team.totalPoints}</span>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `
    : `
      <div class="standings-card">
        <div class="standings-header-row">
          <div style="text-align:center">POS</div>
          <div>PILOTO</div>
          <div class="desktop-only">EQUIPE</div>
          <div style="text-align:right">VIT</div>
          <div style="text-align:right">PÓD</div>
          <div class="desktop-only" style="text-align:right">DIF</div>
          <div style="text-align:right">PTS</div>
        </div>
        ${standings.map((row) => {
          const isMe = Boolean(myDriverId && row.driverId === myDriverId);
          const primaryName = row.isParticipant ? (row.participantName || row.displayName) : row.driverName;
          const displayFlag = row.isParticipant ? '🇧🇷' : row.flag;
          return `
            <div class="standings-row ${row.isParticipant ? 'is-human' : ''} ${isMe ? 'is-me' : ''}" style="--team-color:${escapeHtml(row.teamColor)}">
              <div class="st-pos ${row.position <= 3 ? `top-${row.position}` : ''}">${row.position}</div>
              <div class="st-driver-cell">
                <span class="st-team-stripe"></span>
                <div class="st-driver-info">
                  <div class="st-driver-line">
                    <span class="flag-cell">${escapeHtml(displayFlag)}</span>
                    <span class="st-driver-name">${escapeHtml(primaryName)}</span>
                    ${row.isParticipant && !isMe ? `<span class="human-dot" title="Jogador humano"></span>` : ''}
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
        }).join('')}
      </div>
    `;

  container.innerHTML = `
    <div class="home-spotlight-grid">
      ${nextCardHtml}
      ${lastCardHtml}
    </div>

    <div class="section-header">
      <h2 class="section-title">Tabela</h2>
      <div class="segmented-control" role="tablist" aria-label="Alternar tabela">
        <button type="button" class="seg-btn ${uiState.standingsTab === 'DRIVERS' ? 'active' : ''}" data-action="set-standings-tab" data-stab="DRIVERS">
          Pilotos
        </button>
        <button type="button" class="seg-btn ${uiState.standingsTab === 'CONSTRUCTORS' ? 'active' : ''}" data-action="set-standings-tab" data-stab="CONSTRUCTORS">
          Construtores
        </button>
      </div>
    </div>

    ${tableHtml}
  `;
}

/* ==========================================================================
   2. CALENDÁRIO
   ========================================================================== */
function renderCalendarView() {
  const container = document.getElementById('view-calendar');
  const data = getActiveData();
  if (!data) {
    container.innerHTML = '';
    return;
  }

  const rounds = data.rounds || [];
  const flEnabled = data.activeChampionship?.fastestLapPointEnabled !== false;
  const showEditor = uiState.calendarEditMode || rounds.length === 0;
  const circuitsList = data.circuits?.length ? data.circuits : CIRCUITS_CATALOG;

  const editorHtml = showEditor
    ? `
      <form id="addRoundForm" class="card calendar-editor-bar">
        <div class="form-row cols-3">
          <div class="field-group">
            <label class="field-label" for="newRoundCircuitSelect">Adicionar pista (27 oficiais F1 25)</label>
            <select id="newRoundCircuitSelect" name="circuitId" class="select-control" required>
              ${circuitsList.map((c) => `
                <option value="${escapeHtml(c.id)}">
                  ${escapeHtml(c.flag)} ${escapeHtml(getCircuitLabel(c))}${c.isInverted ? ' [Invertida]' : ''}
                </option>
              `).join('')}
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="newRoundDateInput">Data (opcional)</label>
            <input id="newRoundDateInput" name="raceDate" type="date" class="input-control">
          </div>
          <button type="submit" class="btn btn-primary">+ Adicionar</button>
        </div>
      </form>
    `
    : '';

  const roundsHtml = rounds.length > 0
    ? `<div class="rounds-list">
        ${rounds.map((round, index) => {
          const st = formatRoundStatus(round.status);
          const hasConfirmedRace = round.result?.processingStatus === 'CONFIRMED';
          const winner = round.result?.winnerDriver;
          const flDriver = round.result?.fastestLapDriver || null;

          return `
            <article class="round-card ${round.status === 'NEXT' ? 'round-next' : ''}">
              <div class="round-card-main">
                <div style="display:flex;gap:12px;align-items:center;min-width:0;flex:1">
                  <div class="round-num-box">
                    <small>ETP</small>
                    <strong>${String(round.roundNumber).padStart(2, '0')}</strong>
                  </div>
                  <div class="round-info">
                    <div class="round-meta-line">
                      <span class="round-status-badge ${st.cls}">${st.label}</span>
                      ${round.circuit?.isInverted ? `<span class="inverted-chip">INVERTIDA</span>` : ''}
                      ${round.raceDate ? `<span class="round-date-text">${escapeHtml(formatDateBr(round.raceDate))}</span>` : ''}
                    </div>
                    <h3 class="round-gp-name">${escapeHtml(round.circuit?.flag || '🏁')} ${escapeHtml(getCircuitLabel(round.circuit))}</h3>
                  </div>
                </div>

                <div class="round-action-col">
                  ${hasConfirmedRace ? `
                    <button type="button" class="btn btn-xs btn-secondary" data-action="open-round-detail" data-round-id="${escapeHtml(round.id)}">
                      Resultado
                    </button>
                  ` : `
                    <button type="button" class="btn btn-xs btn-primary" data-action="jump-submit-round" data-round-id="${escapeHtml(round.id)}">
                      Enviar
                    </button>
                  `}
                </div>
              </div>

              ${hasConfirmedRace ? `
                <div class="round-highlights">
                  <div class="round-winners-strip">
                    <span>🏆 <strong>${winner?.isParticipant ? '🇧🇷 ' : ''}${escapeHtml(winner?.displayName || winner?.driverName || '—')}</strong></span>
                    ${flDriver ? `<span>⏱ ${flDriver.isParticipant ? '🇧🇷 ' : ''}${escapeHtml(flDriver.displayName || flDriver.driverName)}${flDriver.fastestLapTime ? ` · <strong class="tabular">${escapeHtml(flDriver.fastestLapTime)}</strong>` : ''}</span>` : ''}
                  </div>
                </div>
              ` : ''}

              ${showEditor ? `
                <div class="round-edit-controls">
                  <button type="button" class="btn btn-xs btn-outline" data-action="move-round" data-round-id="${escapeHtml(round.id)}" data-dir="-1" ${index === 0 ? 'disabled' : ''}>↑</button>
                  <button type="button" class="btn btn-xs btn-outline" data-action="move-round" data-round-id="${escapeHtml(round.id)}" data-dir="1" ${index === rounds.length - 1 ? 'disabled' : ''}>↓</button>
                  <input type="date" class="input-control date-inline-input" value="${escapeHtml(round.raceDate || '')}" data-action="change-round-date" data-round-id="${escapeHtml(round.id)}" aria-label="Data etapa ${round.roundNumber}">
                  <button type="button" class="btn btn-xs btn-danger" data-action="remove-round" data-round-id="${escapeHtml(round.id)}">Remover</button>
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>`
    : `<div class="empty-state"><h3>Calendário vazio</h3><p>Adicione pistas acima.</p></div>`;

  container.innerHTML = `
    <div class="section-header">
      <h2 class="section-title">Calendário (${rounds.length})</h2>
      ${rounds.length > 0 ? `
        <button type="button" class="btn btn-sm ${uiState.calendarEditMode ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-calendar-edit">
          ${uiState.calendarEditMode ? 'Concluir' : 'Editar'}
        </button>
      ` : ''}
    </div>
    ${editorHtml}
    ${roundsHtml}
  `;
}

/* ==========================================================================
   3. ESTATÍSTICAS (POR PILOTO & ESTATÍSTICAS GERAIS)
   ========================================================================== */
function renderStatsSubTabsHtml() {
  const isGeneral = uiState.statsSubTab === 'general';
  return `
    <div class="stats-subtabs-bar" role="tablist" aria-label="Tipo de estatísticas">
      <button
        type="button"
        role="tab"
        aria-selected="${!isGeneral ? 'true' : 'false'}"
        class="stats-subtab-btn ${!isGeneral ? 'active' : ''}"
        data-action="set-stats-subtab"
        data-subtab="pilot"
      >
        Por piloto
      </button>
      <button
        type="button"
        role="tab"
        aria-selected="${isGeneral ? 'true' : 'false'}"
        class="stats-subtab-btn ${isGeneral ? 'active' : ''}"
        data-action="set-stats-subtab"
        data-subtab="general"
      >
        Estatísticas gerais
      </button>
    </div>
  `;
}

function renderGeneralSeasonMatrixHtml(data) {
  const rounds = Array.isArray(data.rounds) ? data.rounds : [];
  const driversMap = Object.fromEntries((data.drivers || []).map((d) => [d.id, d]));
  const participantsByDriver = Object.fromEntries(
    (data.participants || []).map((p) => [p.driverId, p])
  );
  const myDriverId = getUserProfile(data).driver?.id || null;
  const standings = Array.isArray(data.standings) ? data.standings : [];

  const roundMetaList = rounds.map((r) => {
    const circuit = r.circuit || CIRCUITS_BY_ID[r.circuitId] || null;
    const isDisputed = r.result?.processingStatus === 'CONFIRMED';
    const posByDriver = new Map();
    if (isDisputed && Array.isArray(r.result?.positions)) {
      for (const pos of r.result.positions) {
        posByDriver.set(pos.driverId, pos);
      }
    }
    return {
      round: r,
      flag: circuit?.flag || '🏁',
      code: getCircuitShortCode(circuit || r.circuitId),
      isInverted: Boolean(circuit?.isInverted),
      label: getCircuitLabel(circuit),
      isDisputed,
      posByDriver
    };
  });

  if (standings.length === 0) {
    return `<div class="empty-state"><h3>Nenhum piloto disponível no grid</h3></div>`;
  }

  return `
    <div class="season-matrix-card">
      <div class="season-matrix-scroll">
        <table class="season-matrix-table" aria-label="Resultados da temporada">
          <thead>
            <tr>
              <th scope="col" class="matrix-col-driver">Piloto</th>
              ${roundMetaList.map((rm) => `
                <th
                  scope="col"
                  class="matrix-col-track ${rm.isDisputed ? '' : 'is-pending'}"
                  title="Etapa ${rm.round.roundNumber} · ${escapeHtml(rm.label)}"
                >
                  <div class="matrix-track-head">
                    <span class="matrix-track-flag">${escapeHtml(rm.flag)}</span>
                    <span class="matrix-track-code">${escapeHtml(rm.code)}${rm.isInverted ? '<span class="matrix-inv-mark" aria-label="Invertida">↺</span>' : ''}</span>
                  </div>
                </th>
              `).join('')}
              <th scope="col" class="matrix-col-total">TOT</th>
            </tr>
          </thead>
          <tbody>
            ${standings.map((entry) => {
              const driver = driversMap[entry.driverId] || null;
              const participant = participantsByDriver[entry.driverId] || null;
              const isHuman = Boolean(participant || entry.isParticipant);
              const isMe = Boolean(myDriverId && entry.driverId === myDriverId);
              const displayFlag = isHuman ? '🇧🇷' : (entry.flag || driver?.flag || '🏁');
              const displayName = isHuman
                ? (participant?.photoName || participant?.name || entry.displayName)
                : (entry.displayName || driver?.name || entry.driverId);
              const teamName = entry.teamName || driver?.teamName || '';
              const teamColor = entry.teamColor || driver?.teamColor || '#888888';

              const rowClasses = ['matrix-row'];
              if (isHuman) rowClasses.push('is-human');
              if (isMe) rowClasses.push('is-me');

              return `
                <tr class="${rowClasses.join(' ')}">
                  <td class="matrix-col-driver" style="--team-color:${escapeHtml(teamColor)}">
                    <div class="matrix-driver-wrap">
                      <span class="matrix-driver-flag">${escapeHtml(displayFlag)}</span>
                      <div class="matrix-driver-meta">
                        <span class="matrix-driver-name">${escapeHtml(displayName)}</span>
                        <span class="matrix-driver-team">
                          <span class="matrix-team-bar"></span>
                          <span class="matrix-team-label">${escapeHtml(teamName)}</span>
                        </span>
                      </div>
                    </div>
                  </td>
                  ${roundMetaList.map((rm) => {
                    if (!rm.isDisputed) {
                      return `<td class="matrix-col-result is-pending"><span class="matrix-cell-empty">–</span></td>`;
                    }
                    const pos = rm.posByDriver.get(entry.driverId) || null;
                    if (!pos) {
                      return `<td class="matrix-col-result is-pending"><span class="matrix-cell-empty">–</span></td>`;
                    }

                    const isFl = Boolean(pos.fastestLap && pos.status !== 'DSQ');
                    const valClasses = ['matrix-val'];
                    let cellLabel = '–';

                    if (pos.status === 'FINISHED') {
                      cellLabel = String(pos.finishPosition);
                      if (pos.finishPosition === 1) valClasses.push('is-p1');
                      else if (pos.finishPosition === 2) valClasses.push('is-p2');
                      else if (pos.finishPosition === 3) valClasses.push('is-p3');
                    } else if (pos.status === 'DNF') {
                      cellLabel = 'NC';
                      valClasses.push('is-nonfinish');
                    } else if (pos.status === 'DSQ' || pos.status === 'DNS') {
                      cellLabel = pos.status;
                      valClasses.push('is-nonfinish');
                    } else {
                      cellLabel = String(pos.status || '–');
                      valClasses.push('is-nonfinish');
                    }

                    if (isFl) {
                      valClasses.push('is-fl');
                    }

                    return `
                      <td class="matrix-col-result">
                        <span class="${valClasses.join(' ')}"${isFl ? ' title="Volta mais rápida oficial da corrida"' : ''}>${escapeHtml(cellLabel)}</span>
                      </td>
                    `;
                  }).join('')}
                  <td class="matrix-col-total">${entry.totalPoints}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
      <div class="season-matrix-legend">
        <span class="matrix-legend-item"><strong style="color:#FACC15">1</strong> Ouro</span>
        <span class="matrix-legend-item"><strong style="color:#E2E8F0">2</strong> Prata</span>
        <span class="matrix-legend-item"><strong style="color:#E0863B">3</strong> Bronze</span>
        <span class="matrix-legend-item"><span class="matrix-legend-swatch fl-purple"></span> Volta mais rápida</span>
        <span class="matrix-legend-item"><strong>NC</strong> = DNF</span>
      </div>
    </div>
  `;
}

function renderStatsView() {
  const container = document.getElementById('view-stats');
  const data = getActiveData();
  if (!data) {
    container.innerHTML = '';
    return;
  }

  if (uiState.statsSubTab === 'general') {
    container.innerHTML = `
      <div class="section-header">
        <h2 class="section-title">Estatísticas</h2>
      </div>
      ${renderStatsSubTabsHtml()}
      ${renderGeneralSeasonMatrixHtml(data)}
    `;
    return;
  }

  const scoringConfig = data.activeChampionship?.scoringConfig || undefined;
  const participants = data.participants || [];
  if (participants.length === 0) {
    container.innerHTML = `
      <div class="section-header"><h2 class="section-title">Estatísticas</h2></div>
      ${renderStatsSubTabsHtml()}
      <div class="empty-state">
        <h3>Nenhum jogador no grid ainda</h3>
        <button type="button" class="btn btn-sm btn-primary" data-action="open-menu-modal">Escolher assento</button>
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
    circuitId: uiState.selectedCircuitFilterId || null,
    scoringConfig
  });

  if (!profile) return;

  const isCircuitFiltered = Boolean(profile.selectedCircuit);
  const activeScope = isCircuitFiltered ? profile.selectedCircuit.stats : profile.overall;
  const activeHistory = isCircuitFiltered ? profile.selectedCircuit.history : profile.chronologicalHistory;
  const personalBestLapRecords = isCircuitFiltered ? (activeScope.personalBestLapRecords || []) : [];
  const teamColor = profile.driver.teamColor || '#E10600';
  const selectedIsMe = Boolean(myParticipantId && profile.participant.id === myParticipantId);

  const circuitIdsInCalendar = Array.from(new Set(data.rounds.map((r) => r.circuitId)));
  const orderedCircuitOptions = [
    ...circuitIdsInCalendar.map((id) => data.circuits.find((c) => c.id === id)).filter(Boolean),
    ...data.circuits.filter((c) => !circuitIdsInCalendar.includes(c.id))
  ];

  container.innerHTML = `
    <div class="section-header">
      <h2 class="section-title">Estatísticas</h2>
      <div style="min-width:210px">
        <select id="statsCircuitFilterSelect" class="select-control select-sm" aria-label="Filtrar por pista">
          <option value="" ${!uiState.selectedCircuitFilterId ? 'selected' : ''}>Todas as pistas</option>
          ${orderedCircuitOptions.map((c) => `
            <option value="${escapeHtml(c.id)}" ${uiState.selectedCircuitFilterId === c.id ? 'selected' : ''}>
              ${escapeHtml(c.flag)} ${escapeHtml(getCircuitLabel(c))}
            </option>
          `).join('')}
        </select>
      </div>
    </div>

    ${renderStatsSubTabsHtml()}

    <div class="participant-pills" role="tablist">
      ${orderedParticipants.map((p) => {
        const d = p.driver || data.drivers.find((dr) => dr.id === p.driverId);
        const isSelected = p.id === uiState.selectedParticipantId;
        const isMe = Boolean(myParticipantId && p.id === myParticipantId);
        const pName = p.photoName || p.name;
        return `
          <button
            type="button"
            class="participant-pill-btn ${isSelected ? 'active' : ''} ${isMe ? 'is-me' : ''}"
            data-action="select-stats-participant"
            data-participant-id="${escapeHtml(p.id)}"
          >
            <span class="pill-color-bar" style="background:${escapeHtml(d?.teamColor || '#888')}"></span>
            <div>
              <div class="pill-player-name">
                <span>🇧🇷 ${escapeHtml(pName)}</span>
                ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
              </div>
              <div class="pill-team-name">${escapeHtml(d?.teamName || '')}</div>
            </div>
          </button>
        `;
      }).join('')}
    </div>

    <div class="card stats-hero-card" style="border-left:4px solid ${escapeHtml(teamColor)}">
      <div class="card-row-between">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <h3 class="stats-player-title">🇧🇷 ${escapeHtml(profile.participant.photoName || profile.participant.name)}</h3>
            ${selectedIsMe ? `<span class="me-badge">VOCÊ</span>` : ''}
          </div>
          <div class="team-inline" style="--team-color:${escapeHtml(teamColor)}">
            <span class="team-dot"></span>
            <span>${escapeHtml(profile.driver.teamName)}</span>
          </div>
        </div>
        <div class="stats-total-pts tabular">
          ${activeScope.totalPoints}<small>PTS</small>
        </div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="kpi-label">Corridas</span>
        <span class="kpi-value">${activeScope.racesDisputed}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Vitórias</span>
        <span class="kpi-value">${activeScope.wins}</span>
        <span class="kpi-note">${activeScope.winPercentage}%</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Pódios</span>
        <span class="kpi-value">${activeScope.podiums}</span>
        <span class="kpi-note">${activeScope.podiumPercentage}%</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Média</span>
        <span class="kpi-value">${activeScope.averageFinishPosition !== null ? `P${activeScope.averageFinishPosition}` : '—'}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Melhor / Pior</span>
        <span class="kpi-value">
          ${activeScope.bestFinish !== null ? `P${activeScope.bestFinish}` : '—'}<span class="kpi-sep">/</span>${activeScope.worstFinish !== null ? `P${activeScope.worstFinish}` : '—'}
        </span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">Volta Rápida</span>
        <span class="kpi-value">${activeScope.fastestLaps}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">DNF / DSQ</span>
        <span class="kpi-value">${activeScope.dnfDsqCount}</span>
      </div>
    </div>

    ${isCircuitFiltered ? `
      <div class="card">
        <div class="card-row-between" style="margin-bottom:8px">
          <h3 class="card-subtitle">⏱ Melhores voltas nesta pista (${personalBestLapRecords.length})</h3>
        </div>
        ${personalBestLapRecords.length > 0 ? `
          <div class="fl-records-list">
            ${personalBestLapRecords.map((rec) => `
              <div class="fl-record-row ${rec.isRaceFastestLap ? 'is-race-fl' : ''}">
                <div style="min-width:0">
                  <div class="fl-record-track">${escapeHtml(rec.flag)} Etapa ${rec.roundNumber}</div>
                  <div class="fl-record-meta">${rec.raceDate ? escapeHtml(formatDateBr(rec.raceDate)) : escapeHtml(rec.shortName || rec.grandPrix)}</div>
                </div>
                <span class="fl-time-pill tabular ${rec.isRaceFastestLap ? 'purple' : 'standard'}">
                  ${escapeHtml(rec.bestLapTime)}
                </span>
              </div>
            `).join('')}
          </div>
        ` : `<div class="inline-empty">Nenhuma melhor volta registrada nesta pista.</div>`}
      </div>
    ` : ''}

    <div class="card">
      <div class="card-row-between" style="margin-bottom:8px">
        <h3 class="card-subtitle">Evolução</h3>
        <div class="segmented-control">
          <button type="button" class="seg-btn ${uiState.evolutionChartMode === 'points' ? 'active' : ''}" data-action="set-evolution-mode" data-mode="points">Pontos</button>
          <button type="button" class="seg-btn ${uiState.evolutionChartMode === 'position' ? 'active' : ''}" data-action="set-evolution-mode" data-mode="position">Posição</button>
        </div>
      </div>
      <div class="telemetry-chart-wrap">
        ${renderPerformanceEvolutionSvg(
          isCircuitFiltered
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

    <div class="card">
      <h3 class="card-subtitle" style="margin-bottom:8px">Distribuição de chegadas</h3>
      <div class="telemetry-chart-wrap">
        ${renderPositionDistributionSvg(activeScope.positionCounts, teamColor)}
      </div>
    </div>

    <div class="card">
      <h3 class="card-subtitle" style="margin-bottom:8px">Histórico</h3>
      ${activeHistory.length > 0 ? `
        <div>
          ${activeHistory.map((item) => {
            const isRaceFl = Boolean(item.fastestLap && item.status !== 'DSQ');
            return `
              <div class="history-row">
                <div class="round-num-box" style="width:38px;height:38px">
                  <small>E</small>
                  <strong>${item.roundNumber}</strong>
                </div>
                <div style="min-width:0">
                  <div style="font-weight:700;font-size:0.9rem;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <span>${escapeHtml(item.flag)} ${escapeHtml(item.shortName || item.grandPrix)}</span>
                    ${isRaceFl ? `<span class="fl-badge">VR</span>` : ''}
                  </div>
                  <div style="font-size:0.76rem;color:var(--text-secondary)">
                    Chegada: ${item.status === 'FINISHED' ? `P${item.finishPosition}` : escapeHtml(item.status)}
                    ${isCircuitFiltered && item.bestLapTime ? ` · <span class="tabular ${isRaceFl ? 'lap-time-purple' : 'lap-time-default'}">${escapeHtml(item.bestLapTime)}</span>` : ''}
                  </div>
                </div>
                <div class="tabular" style="text-align:right;font-weight:800;font-size:0.92rem">
                  +${item.totalPoints}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      ` : `<div class="inline-empty">Nenhuma corrida disputada.</div>`}
    </div>
  `;
}

/* ==========================================================================
   4. ENVIAR RESULTADO (APENAS CORRIDA · 1 FOTO COM AUTOPREENCHIMENTO · VR UNIVERSAL)
   ========================================================================== */
function renderSubmitView() {
  const container = document.getElementById('view-submit');
  const data = getActiveData();
  if (!data) {
    container.innerHTML = '';
    return;
  }

  syncManualRowsWithRound(false);
  const rounds = data.rounds || [];
  const flEnabled = data.activeChampionship?.fastestLapPointEnabled !== false;
  const scoringConfig = data.activeChampionship?.scoringConfig || undefined;
  const driversMap = Object.fromEntries(data.drivers.map((d) => [d.id, d]));
  const participantsByDriver = Object.fromEntries((data.participants || []).map((p) => [p.driverId, p]));

  if (rounds.length === 0) {
    container.innerHTML = `
      <div class="section-header"><h2 class="section-title">Enviar resultado</h2></div>
      <div class="empty-state">
        <h3>Nenhuma etapa no calendário</h3>
        <button type="button" class="btn btn-sm btn-primary" data-action="switch-tab" data-tab="calendar">Ir para Calendário</button>
      </div>
    `;
    return;
  }

  const photos = uiState.visionPhotos;
  const canAddMore = photos.length < MAX_VISION_IMAGES && !uiState.visionAnalyzing && !uiState.visionCompressing;
  const reviewRowsCount = uiState.manualRows.filter((r) => r.needsReview).length;
  const selectedRound = rounds.find((r) => r.id === uiState.submitRoundId) || null;
  const willOverwriteConfirmed = isOverwritingConfirmedRace(selectedRound);
  const hasVisionDraft = Boolean(uiState.visionSummary);

  const summaryWarnings = hasVisionDraft ? (uiState.visionSummary.warnings || []) : [];
  const hasActionableWarnings = summaryWarnings.some((w) => w.severity !== 'info');

  const visionSummaryHtml = hasVisionDraft
    ? `
      <div class="vision-summary-box ${hasActionableWarnings ? 'has-warnings' : ''}" style="margin-bottom:12px">
        <div class="card-row-between">
          <strong style="color:${hasActionableWarnings ? 'var(--amber)' : 'var(--emerald)'};font-size:0.86rem">
            ${hasActionableWarnings
              ? `⚠️ ${uiState.visionSummary.extractedCount}/20 lidos · Revise os alertas`
              : `✓ ${uiState.visionSummary.extractedCount}/20 lidos com sucesso`}
          </strong>
          ${reviewRowsCount > 0 ? `
            <button type="button" class="btn btn-xs btn-outline" data-action="dismiss-all-row-warnings">
              Conferir (${reviewRowsCount})
            </button>
          ` : ''}
        </div>
        ${summaryWarnings.length > 0 ? `
          <ul class="vision-warnings-list">
            ${summaryWarnings.map((w) => `
              <li class="vision-warning-item sev-${escapeHtml(w.severity || 'warning')}">${escapeHtml(w.message)}</li>
            `).join('')}
          </ul>
        ` : ''}
      </div>
    `
    : '';

  // Bloco de etapa na conferência
  let roundSelectorHtml = '';
  if (hasVisionDraft && uiState.detectedRoundAuto && selectedRound && !uiState.showRoundSelectorOverride) {
    roundSelectorHtml = `
      <div class="detected-track-banner">
        <div class="detected-track-main">
          <span class="detected-track-check">✓</span>
          <span>
            Pista identificada: ${escapeHtml(selectedRound.circuit?.flag || '🏁')}
            <strong>${escapeHtml(getCircuitLabel(selectedRound.circuit))}</strong>
            · Etapa ${selectedRound.roundNumber}
          </span>
        </div>
        <button type="button" class="btn btn-xs btn-ghost" data-action="toggle-round-override">Trocar</button>
      </div>
    `;
  } else {
    const needsManualPick = hasVisionDraft && !selectedRound;
    roundSelectorHtml = `
      <div class="round-select-box ${needsManualPick ? 'needs-selection' : ''}">
        ${needsManualPick ? `
          <div class="round-select-alert-text">
            ⚠️ Pista não identificada automaticamente${uiState.detectedTrackName ? ` ("${escapeHtml(uiState.detectedTrackName)}")` : ''}. Escolha a etapa antes de salvar:
          </div>
        ` : ''}
        <div class="field-group">
          <label class="field-label" for="submitRoundSelect">Etapa da corrida</label>
          <select id="submitRoundSelect" class="select-control" required>
            ${needsManualPick ? `<option value="" selected disabled>Selecione a pista...</option>` : ''}
            ${rounds.map((r) => `
              <option value="${escapeHtml(r.id)}" ${r.id === uiState.submitRoundId ? 'selected' : ''}>
                E${r.roundNumber} · ${escapeHtml(r.circuit?.flag || '🏁')} ${escapeHtml(getCircuitLabel(r.circuit))}${r.status === 'COMPLETED' ? ' (Realizada)' : ''}
              </option>
            `).join('')}
          </select>
        </div>
      </div>
    `;
  }

  // Bloco universal e sempre editável de Volta Mais Rápida (piloto + tempo)
  let liveFlAlertMessage = '';
  if (uiState.fastestLapAlertType === 'MISSING_BOTH' && !uiState.fastestLapDriverId) {
    liveFlAlertMessage = 'Volta mais rápida não identificada nas imagens — defina piloto e tempo manualmente abaixo.';
  } else if (
    (uiState.fastestLapAlertType === 'MISSING_BOTH' || uiState.fastestLapAlertType === 'MISSING_TIME') &&
    uiState.fastestLapDriverId &&
    !uiState.fastestLapTime.trim()
  ) {
    liveFlAlertMessage = 'Tempo da volta mais rápida não identificado — preencha manualmente (ou salve sem tempo).';
  }

  const fastestLapEditorHtml = `
    <div id="fastestLapEditorCard" class="fl-editor-card ${liveFlAlertMessage ? 'has-alert' : ''}">
      <div class="fl-editor-header">
        <span class="fl-editor-title">⏱ Volta Mais Rápida</span>
        <span class="fl-mode-badge ${flEnabled ? 'active' : 'stat'}">
          ${flEnabled ? '+1 pt (Top 10)' : 'Apenas estatística'}
        </span>
      </div>
      ${liveFlAlertMessage ? `
        <div id="fastestLapAlertBanner" class="fl-alert-banner" role="status">
          ⚠️ ${escapeHtml(liveFlAlertMessage)}
        </div>
      ` : ''}
      <div class="fl-editor-grid">
        <div class="field-group">
          <label class="field-label" for="fastestLapDriverSelect">Piloto</label>
          <select id="fastestLapDriverSelect" class="select-control select-sm">
            <option value="" ${!uiState.fastestLapDriverId ? 'selected' : ''}>Nenhum</option>
            ${uiState.manualRows.map((row, idx) => {
              const label = getDisplayDriverLabel(row.driverId, driversMap, participantsByDriver);
              const isDsq = row.status === 'DSQ';
              return `
                <option value="${escapeHtml(row.driverId)}" ${row.driverId === uiState.fastestLapDriverId ? 'selected' : ''} ${isDsq ? 'disabled' : ''}>
                  ${idx + 1}º · ${escapeHtml(label)}${isDsq ? ' (DSQ)' : ''}
                </option>
              `;
            }).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="fastestLapTimeInput">Tempo</label>
          <input
            id="fastestLapTimeInput"
            type="text"
            inputmode="decimal"
            maxlength="16"
            class="input-control input-sm tabular"
            placeholder="Ex.: 1:18.432"
            value="${escapeHtml(uiState.fastestLapTime)}"
          >
        </div>
      </div>
    </div>
  `;

  const manualGridHtml = uiState.manualEditorOpen
    ? `
      <form id="manualResultForm" style="margin-top:14px">
        ${visionSummaryHtml}
        ${roundSelectorHtml}
        ${fastestLapEditorHtml}

        <div class="manual-grid-list">
          ${uiState.manualRows.map((row, idx) => {
            const posNumber = idx + 1;
            const isFastestLapHolder = Boolean(
              uiState.fastestLapDriverId &&
              row.driverId === uiState.fastestLapDriverId &&
              row.status !== 'DSQ'
            );
            const previewCalc = calculateDriverRacePoints(
              {
                qualifyingPosition: null,
                finishPosition: posNumber,
                status: row.status,
                fastestLap: isFastestLapHolder
              },
              scoringConfig
            );

            const selectedDriver = driversMap[row.driverId];
            const isHumanRow = Boolean(participantsByDriver[row.driverId]);
            const rowHasWarning = Boolean(row.needsReview);
            const rowNotes = Array.isArray(row.warningMessages) && row.warningMessages.length > 0
              ? row.warningMessages.join(' · ')
              : (row.notes || '');

            return `
              <div class="manual-grid-row ${flEnabled ? '' : 'no-fl'} ${rowHasWarning ? 'needs-review' : ''}" style="border-left:3px solid ${escapeHtml(selectedDriver?.teamColor || '#666')}">
                <div class="pos-badge ${posNumber <= 3 ? `pos-${posNumber}` : ''}">${posNumber}º</div>

                <select class="select-control select-sm" data-manual-field="driverId" data-row-idx="${idx}" aria-label="Posição ${posNumber}">
                  ${data.drivers.map((d) => {
                    const label = getDisplayDriverLabel(d.id, driversMap, participantsByDriver);
                    return `
                      <option value="${escapeHtml(d.id)}" ${d.id === row.driverId ? 'selected' : ''}>
                        ${escapeHtml(label)}
                      </option>
                    `;
                  }).join('')}
                </select>

                <div class="row-move-btns">
                  <button type="button" class="row-move-btn" data-action="move-manual-row" data-row-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="Subir">↑</button>
                  <button type="button" class="row-move-btn" data-action="move-manual-row" data-row-idx="${idx}" data-dir="1" ${idx === uiState.manualRows.length - 1 ? 'disabled' : ''} aria-label="Descer">↓</button>
                </div>

                <div class="manual-row-controls">
                  <select class="select-control select-sm" data-manual-field="status" data-row-idx="${idx}" aria-label="Status ${posNumber}">
                    ${RACE_STATUSES.map((st) => `<option value="${st}" ${row.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                  </select>
                  ${flEnabled ? `
                    <label class="fl-check-label" title="Volta mais rápida (+1 pt no Top 10)">
                      <input type="checkbox" ${isFastestLapHolder ? 'checked' : ''} ${row.status === 'DSQ' ? 'disabled' : ''} data-manual-field="fastestLap" data-row-idx="${idx}">
                      <span>VR</span>
                    </label>
                  ` : ''}
                  <div class="tabular" style="text-align:right;font-weight:800;font-size:0.84rem">
                    ${previewCalc.totalPoints}
                  </div>
                </div>

                ${isHumanRow ? `
                  <div class="human-best-lap-strip">
                    <label class="human-best-lap-label" for="humanBestLap-${idx}">
                      ⏱ Melhor volta${isFastestLapHolder ? ' · VR da corrida' : ''}
                    </label>
                    <input
                      id="humanBestLap-${idx}"
                      type="text"
                      inputmode="decimal"
                      maxlength="16"
                      class="input-control input-sm tabular human-best-lap-input ${isFastestLapHolder ? 'lap-time-purple' : ''}"
                      data-human-best-lap-idx="${idx}"
                      placeholder="Ex.: 1:18.432"
                      value="${escapeHtml(isFastestLapHolder ? uiState.fastestLapTime : (row.bestLapTime || ''))}"
                    >
                  </div>
                ` : ''}

                ${rowHasWarning ? `
                  <div class="manual-row-note">
                    <span>⚠️ ${escapeHtml(rowNotes || 'Conferir posição')}</span>
                    <button type="button" class="btn btn-xs btn-outline" data-action="dismiss-row-warning" data-row-idx="${idx}">OK</button>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>

        <div style="margin-top:14px;display:flex;justify-content:flex-end">
          <button type="submit" class="btn btn-primary btn-lg" style="width:100%" ${!selectedRound ? 'disabled' : ''}>
            ${!selectedRound ? 'Selecione a pista para salvar' : (willOverwriteConfirmed ? 'Sobrescrever resultado oficial' : 'Salvar resultado oficial')}
          </button>
        </div>
      </form>
    `
    : '';

  container.innerHTML = `
    <div class="section-header">
      <h2 class="section-title">Enviar resultado</h2>
    </div>

    <div class="card">
      <!-- Área Única de Upload (1 a 2 fotos — pista e volta rápida detectadas automaticamente) -->
      <div class="unified-upload-zone ${photos.length > 0 ? 'has-photos' : ''}">
        <div class="card-row-between" style="margin-bottom:10px">
          <strong style="font-size:0.88rem">Fotos da corrida</strong>
          <span class="season-tag tabular">${photos.length}/${MAX_VISION_IMAGES}</span>
        </div>

        ${photos.length > 0 ? `
          <div class="unified-thumbs-row">
            ${photos.map((photo, idx) => `
              <div class="unified-thumb-card">
                <img src="${escapeHtml(photo.url)}" alt="Foto ${idx + 1}">
                <button
                  type="button"
                  class="thumb-remove-btn"
                  data-action="remove-vision-photo"
                  data-idx="${idx}"
                  aria-label="Remover foto ${idx + 1}"
                  ${uiState.visionAnalyzing ? 'disabled' : ''}
                >✕</button>
                <span class="thumb-meta tabular">${(photo.sizeBytes / 1024).toFixed(0)} KB</span>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${uiState.visionCompressing ? `
          <div class="inline-loading-row">
            <span class="vision-spinner"></span>
            <span>Otimizando foto...</span>
          </div>
        ` : canAddMore ? `
          <div class="upload-actions-row">
            <label class="btn btn-sm btn-secondary" style="flex:1" for="unifiedGalleryInput">
              🖼️ Galeria ${photos.length > 0 ? '(+1)' : '(1–2 fotos)'}
            </label>
            <label class="btn btn-sm btn-outline" style="flex:1" for="unifiedCameraInput">
              📷 Câmera
            </label>
          </div>
        ` : ''}

        <input id="unifiedGalleryInput" type="file" accept="image/*" multiple class="hidden" ${!canAddMore ? 'disabled' : ''}>
        <input id="unifiedCameraInput" type="file" accept="image/*" capture="environment" class="hidden" ${!canAddMore ? 'disabled' : ''}>
      </div>

      ${uiState.visionAnalyzing ? `
        <div class="vision-loading-panel" role="status" aria-live="polite">
          <span class="vision-spinner"></span>
          <strong>Analisando fotos e pista com IA...</strong>
        </div>
      ` : ''}

      ${uiState.visionError ? `
        <div class="vision-error-box" role="alert">
          <span>${escapeHtml(uiState.visionError)}</span>
          ${uiState.visionErrorDetail ? `
            <div class="tabular" style="margin-top:6px;font-size:0.72rem;opacity:0.8;word-break:break-word">
              ${escapeHtml(uiState.visionErrorDetail)}
            </div>
          ` : ''}
        </div>
      ` : ''}

      <div style="margin-top:12px">
        <button
          id="analyzeVisionBtn"
          type="button"
          class="btn btn-primary btn-lg"
          style="width:100%"
          ${photos.length === 0 || uiState.visionAnalyzing || uiState.visionCompressing ? 'disabled' : ''}
        >
          ${uiState.visionAnalyzing ? 'Analisando...' : 'Analisar com IA'}
        </button>
      </div>
    </div>

    <div id="conferenceSectionCard" class="card">
      <div class="card-row-between">
        <h3 class="card-subtitle">Conferência da corrida (20)</h3>
        <button type="button" class="btn btn-xs btn-secondary" data-action="toggle-manual-editor">
          ${uiState.manualEditorOpen ? 'Recolher' : 'Lançar manualmente'}
        </button>
      </div>
      ${manualGridHtml}
    </div>
  `;
}

/* ==========================================================================
   MODAIS (CONVITE, PERFIL/MENU, DETALHES DA ETAPA, CONFIRMAÇÃO DARK)
   ========================================================================== */
function renderInviteModal() {
  const backdrop = document.getElementById('inviteModalBackdrop');
  if (!uiState.inviteModalOpen) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  const code = getActiveCode();
  const inviteUrl = buildInviteUrl(code);
  const body = document.getElementById('inviteModalBody');
  body.innerHTML = `
    <div class="invite-code-box">
      <span class="field-label">CÓDIGO DO CAMPEONATO</span>
      <div class="invite-code-display tabular">${escapeHtml(code)}</div>
      <div class="invite-link-preview">${escapeHtml(inviteUrl)}</div>
    </div>

    <div class="invite-buttons-col">
      <button type="button" class="btn btn-primary btn-lg" style="width:100%" data-action="copy-full-invite">
        Copiar convite (código + link)
      </button>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <button type="button" class="btn btn-sm btn-secondary" data-action="copy-invite-code">Copiar código</button>
        <button type="button" class="btn btn-sm btn-secondary" data-action="copy-invite-link">Copiar link</button>
      </div>
    </div>
  `;
}

function renderMenuModal() {
  const backdrop = document.getElementById('menuModalBackdrop');
  if (!uiState.menuModalOpen) {
    backdrop.classList.add('hidden');
    return;
  }
  backdrop.classList.remove('hidden');

  const data = getActiveData();
  const code = getActiveCode();
  const champ = data?.activeChampionship;
  const flEnabled = champ?.fastestLapPointEnabled !== false;
  const profile = getUserProfile(data);
  const participants = data?.participants || [];
  const occupiedByDriver = new Map(participants.map((p) => [p.driverId, p]));

  const body = document.getElementById('menuModalBody');
  body.innerHTML = `
    <!-- Seu Assento Atual -->
    <div class="card">
      <div class="card-row-between" style="margin-bottom:10px">
        <h3 class="card-subtitle">Seu assento</h3>
        <button type="button" class="btn btn-xs btn-secondary" data-action="open-invite-from-menu">
          Convite #${escapeHtml(code)}
        </button>
      </div>

      ${profile.mode === 'participant' && profile.participant ? `
        <form id="updateMySeatForm" class="form-row">
          <div class="field-group">
            <label class="field-label" for="myPhotoNameInput">Nome exato nas fotos</label>
            <input
              id="myPhotoNameInput"
              name="photoName"
              maxlength="40"
              class="input-control"
              value="${escapeHtml(profile.participant.photoName || profile.participant.name)}"
              required
            >
          </div>
          <div class="field-group">
            <label class="field-label" for="myDriverSeatSelect">Assento no grid</label>
            <select id="myDriverSeatSelect" name="driverId" class="select-control">
              ${(data?.drivers || DRIVERS_ENRICHED).map((d) => {
                const holder = occupiedByDriver.get(d.id);
                const isMine = d.id === profile.participant.driverId;
                const isOther = holder && holder.id !== profile.participant.id;
                let optLabel = `${d.flag} ${d.name} — ${d.teamName}`;
                if (isMine) {
                  optLabel = `🇧🇷 ${profile.participant.photoName || profile.participant.name} — ${d.teamName} (Atual)`;
                } else if (isOther) {
                  optLabel = `🇧🇷 ${holder.photoName || holder.name} — ${d.teamName} (Ocupado)`;
                }
                return `
                  <option value="${escapeHtml(d.id)}" ${isMine ? 'selected' : ''} ${isOther ? 'disabled' : ''}>
                    ${escapeHtml(optLabel)}
                  </option>
                `;
              }).join('')}
            </select>
          </div>
          <div style="display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap">
            <button type="button" class="btn btn-xs btn-ghost" data-action="switch-to-visitor">Virar Visitante</button>
            <button type="submit" class="btn btn-sm btn-primary">Salvar assento</button>
          </div>
        </form>
      ` : `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <span style="font-size:0.86rem;color:var(--text-secondary)">Modo Visitante (sem assento vinculado)</span>
          <button type="button" class="btn btn-sm btn-primary" data-action="pick-seat-in-current">Escolher assento</button>
        </div>
      `}
    </div>

    <!-- Jogadores Humanos da Liga -->
    ${participants.length > 0 ? `
      <div class="card">
        <h3 class="card-subtitle" style="margin-bottom:8px">Jogadores humanos (${participants.length}/20)</h3>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${participants.map((p) => {
            const d = p.driver || data?.drivers?.find((dr) => dr.id === p.driverId);
            const isMe = profile.mode === 'participant' && profile.participant?.id === p.id;
            return `
              <div class="menu-player-row" style="border-left-color:${escapeHtml(d?.teamColor || '#888')}">
                <div style="min-width:0">
                  <div style="font-weight:700;font-size:0.88rem;display:flex;align-items:center;gap:6px">
                    <span>🇧🇷 ${escapeHtml(p.photoName || p.name)}</span>
                    ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
                  </div>
                  <div style="font-size:0.75rem;color:var(--text-secondary)">${escapeHtml(d?.teamName || '')}</div>
                </div>
                <div style="display:flex;gap:6px">
                  ${!isMe ? `<button type="button" class="btn btn-xs btn-secondary" data-action="switch-seat-to-existing" data-participant-id="${escapeHtml(p.id)}">Usar</button>` : ''}
                  <button type="button" class="btn btn-xs btn-danger" data-action="remove-participant" data-participant-id="${escapeHtml(p.id)}">Remover</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : ''}

    <!-- Nome e Regras do Campeonato -->
    ${champ ? `
      <div class="card">
        <form id="renameChampionshipForm" class="form-row cols-2-btn">
          <div class="field-group">
            <label class="field-label" for="renameChampInput">Nome do campeonato</label>
            <input id="renameChampInput" name="name" maxlength="64" class="input-control" value="${escapeHtml(champ.name)}" required>
          </div>
          <button type="submit" class="btn btn-sm btn-secondary">Salvar</button>
        </form>
        <div style="margin-top:10px;font-size:0.76rem;color:var(--text-secondary)">
          Volta Mais Rápida (+1 pt): <strong>${flEnabled ? 'Ativada' : 'Apenas estatística'}</strong>
        </div>
      </div>
    ` : ''}

    <!-- Navegação / Ações da Liga -->
    <div class="card" style="display:flex;flex-direction:column;gap:8px">
      <button type="button" class="btn btn-secondary" style="width:100%" data-action="leave-to-entry">
        Trocar de campeonato
      </button>
      <button type="button" class="btn btn-danger" style="width:100%" data-action="delete-championship">
        Apagar campeonato
      </button>
    </div>
  `;
}

function renderRoundDetailModal() {
  const backdrop = document.getElementById('roundModalBackdrop');
  if (!uiState.roundDetailModalId) {
    backdrop.classList.add('hidden');
    return;
  }

  const data = getActiveData();
  const round = data?.rounds?.find((r) => r.id === uiState.roundDetailModalId);
  if (!round || !round.result) {
    uiState.roundDetailModalId = null;
    backdrop.classList.add('hidden');
    return;
  }

  backdrop.classList.remove('hidden');
  document.getElementById('roundModalKicker').textContent =
    `ETAPA ${round.roundNumber}${round.raceDate ? ` · ${formatDateBr(round.raceDate)}` : ''}`;
  document.getElementById('roundModalTitle').textContent =
    `${round.circuit?.flag || '🏁'} ${getCircuitLabel(round.circuit)}`;

  const positions = round.result.positions || [];
  const myDriverId = getMyDriverId(data);
  const raceOrdered = [...positions].sort((a, b) => a.finishPosition - b.finishPosition);

  const body = document.getElementById('roundModalBody');
  body.innerHTML = `
    <div class="card-row-between" style="margin-bottom:12px">
      ${round.result.submittedBy ? `
        <span class="submitter-chip">Enviado por <strong>${escapeHtml(round.result.submittedBy)}</strong></span>
      ` : `<span class="season-tag">RESULTADO OFICIAL</span>`}
      <div style="display:flex;gap:6px">
        <button type="button" class="btn btn-xs btn-outline" data-action="edit-round-result" data-round-id="${escapeHtml(round.id)}">Editar</button>
        <button type="button" class="btn btn-xs btn-danger" data-action="delete-round-result" data-round-id="${escapeHtml(round.id)}">Apagar</button>
      </div>
    </div>

    <div class="standings-card">
      <div class="standings-header-row" style="grid-template-columns:36px minmax(0,1fr) 58px 54px">
        <div style="text-align:center">POS</div>
        <div>PILOTO</div>
        <div style="text-align:center">ST</div>
        <div style="text-align:right">PTS</div>
      </div>
      ${raceOrdered.map((p) => {
        const isMe = Boolean(myDriverId && p.driverId === myDriverId);
        const flagIcon = p.isParticipant ? '🇧🇷' : (p.flag || '');
        return `
          <div class="standings-row ${p.isParticipant ? 'is-human' : ''} ${isMe ? 'is-me' : ''}" style="grid-template-columns:36px minmax(0,1fr) 58px 54px;--team-color:${escapeHtml(p.teamColor)}">
            <div class="st-pos ${p.finishPosition <= 3 && p.status === 'FINISHED' ? `top-${p.finishPosition}` : ''}">${p.finishPosition}</div>
            <div class="st-driver-cell">
              <span class="st-team-stripe"></span>
              <div class="st-driver-info">
                <div class="st-driver-line">
                  <span class="flag-cell">${escapeHtml(flagIcon)}</span>
                  <span class="st-driver-name">${escapeHtml(p.displayName || p.driverName)}</span>
                  ${isMe ? `<span class="me-badge">VOCÊ</span>` : ''}
                  ${p.fastestLap && p.status !== 'DSQ' ? `<span class="fl-badge">VR${p.fastestLapTime ? ` ${escapeHtml(p.fastestLapTime)}` : ''}</span>` : ''}
                </div>
                <div class="st-subline">${escapeHtml(p.teamName)}</div>
              </div>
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
  `;
}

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
  document.getElementById('confirmModalBody').innerHTML = `
    <p style="margin:0;font-size:0.88rem;color:var(--text-secondary)">${escapeHtml(modal.message)}</p>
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
  if (typeof resolver === 'function') resolver(accepted);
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

/* ==========================================================================
   RENDER PRINCIPAL
   ========================================================================== */
function renderApp() {
  const onboardingEl = document.getElementById('onboardingShell');
  const champShellEl = document.getElementById('championshipShell');

  if (uiState.screen !== 'championship') {
    onboardingEl.classList.remove('hidden');
    champShellEl.classList.add('hidden');
    if (uiState.screen === 'entry') onboardingEl.innerHTML = renderEntryScreen();
    else if (uiState.screen === 'create') onboardingEl.innerHTML = renderCreateScreen();
    else if (uiState.screen === 'join') onboardingEl.innerHTML = renderJoinScreen();
    renderConfirmModal();
    return;
  }

  onboardingEl.classList.add('hidden');
  champShellEl.classList.remove('hidden');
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

  renderInviteModal();
  renderMenuModal();
  renderRoundDetailModal();
  renderConfirmModal();
}

function switchTab(tabName) {
  if (!['home', 'calendar', 'stats', 'submit'].includes(tabName)) return;
  uiState.activeTab = tabName;
  renderApp();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ==========================================================================
   UPLOAD UNIFICADO (1 A 2 FOTOS) & GEMINI VISION
   ========================================================================== */
async function handleUnifiedFilesSelected(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (files.length === 0) return;

  const availableSlots = MAX_VISION_IMAGES - uiState.visionPhotos.length;
  if (availableSlots <= 0) {
    showToast(`Limite de ${MAX_VISION_IMAGES} fotos atingido.`);
    return;
  }

  const toProcess = files.slice(0, availableSlots);
  if (files.length > availableSlots) {
    showToast(`Máximo de ${MAX_VISION_IMAGES} fotos por análise.`);
  }

  uiState.visionCompressing = true;
  uiState.visionError = '';
  uiState.visionErrorDetail = '';
  renderApp();

  try {
    for (const file of toProcess) {
      const compressed = await compressImageForVision(file, {
        maxDimension: 1280,
        quality: 0.78
      });
      if (uiState.visionPhotos.length < MAX_VISION_IMAGES) {
        uiState.visionPhotos.push(compressed);
      }
    }
  } catch (err) {
    uiState.visionError = err?.message || 'Não foi possível preparar a imagem.';
    showToast(uiState.visionError);
  } finally {
    uiState.visionCompressing = false;
    renderApp();
  }
}

function removeVisionPhotoAt(idx) {
  const item = uiState.visionPhotos[idx];
  if (item?.url) URL.revokeObjectURL(item.url);
  if (item) item.base64Data = '';
  uiState.visionPhotos.splice(idx, 1);
  uiState.visionError = '';
  renderApp();
}

function clearAllVisionPhotos() {
  for (const item of uiState.visionPhotos) {
    if (item?.url) URL.revokeObjectURL(item.url);
    if (item) item.base64Data = '';
  }
  uiState.visionPhotos = [];
}

function formatTechnicalVisionError(err) {
  if (!err || typeof err !== 'object') return '';
  const statusPart = err.upstreamStatus
    ? `HTTP ${err.upstreamStatus}`
    : (err.httpStatus ? `HTTP ${err.httpStatus}` : (err.code ? `Código ${err.code}` : ''));
  const modelPart = Array.isArray(err.attemptedModels) && err.attemptedModels.length > 1
    ? `modelos: ${err.attemptedModels.join(', ')}`
    : (err.model ? `modelo ${err.model}` : '');
  const header = [statusPart, modelPart ? `(${modelPart})` : ''].filter(Boolean).join(' ');
  const msg = err.upstreamMessage ? String(err.upstreamMessage).trim() : '';
  if (!header && !msg) return '';
  return header && msg ? `${header} — ${msg}` : (header || msg);
}

async function runGeminiVisionAnalysis() {
  if (uiState.visionAnalyzing) return;
  const payloadImages = uiState.visionPhotos.map((p) => ({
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
        roundId: null,
        captureScope: 'RACE',
        images: payloadImages
      },
      { requireImageData: true }
    );
  } catch (err) {
    uiState.visionError = err.message || 'Revise as fotos selecionadas.';
    uiState.visionErrorDetail = '';
    renderApp();
    return;
  }

  uiState.visionAnalyzing = true;
  uiState.visionError = '';
  uiState.visionErrorDetail = '';
  renderApp();

  try {
    const data = getActiveData();
    const res = await client.prepareVisionUpload({
      championshipId: data?.activeChampionship?.id,
      captureScope: 'RACE',
      images: payloadImages
    });

    const vision = res?.vision;
    if (!vision || !Array.isArray(vision.conferenceGrid) || vision.conferenceGrid.length !== 20) {
      throw new Error('Resposta incompleta da leitura por IA.');
    }

    const rounds = data?.rounds || [];
    const matchedRound = vision.detectedRoundId
      ? rounds.find((r) => r.id === vision.detectedRoundId) || null
      : null;

    uiState.detectedTrackName = vision.detectedTrackName || '';
    if (matchedRound) {
      uiState.submitRoundId = matchedRound.id;
      uiState.detectedRoundAuto = true;
      uiState.showRoundSelectorOverride = false;
    } else {
      uiState.submitRoundId = '';
      uiState.detectedRoundAuto = false;
      uiState.showRoundSelectorOverride = true;
    }

    const detectedFlDriverId = vision.fastestLapDriverId || '';
    const detectedFlTime = vision.fastestLapTime || '';
    uiState.fastestLapDriverId = detectedFlDriverId;
    uiState.fastestLapTime = detectedFlTime;
    if (!detectedFlDriverId) {
      uiState.fastestLapAlertType = 'MISSING_BOTH';
    } else if (!detectedFlTime) {
      uiState.fastestLapAlertType = 'MISSING_TIME';
    } else {
      uiState.fastestLapAlertType = '';
    }

    uiState.manualRows = vision.conferenceGrid.map((row, idx) => ({
      driverId: row.driverId,
      finishPosition: idx + 1,
      status: row.status || 'FINISHED',
      fastestLap: Boolean(detectedFlDriverId && row.driverId === detectedFlDriverId && row.status !== 'DSQ'),
      bestLapTime: row.bestLapTime || '',
      aiExtracted: Boolean(row.aiExtracted),
      autoFilled: Boolean(row.autoFilled),
      confidence: typeof row.confidence === 'number' ? row.confidence : 1,
      deduplicated: Boolean(row.deduplicated),
      needsReview: Boolean(row.needsReview),
      notes: row.notes || '',
      warningMessages: Array.isArray(row.warningMessages) ? [...row.warningMessages] : []
    }));

    const warningsList = Array.isArray(vision.warnings) ? vision.warnings : [];
    const hasActionable = warningsList.some((w) => w.severity !== 'info');

    uiState.visionSummary = {
      model: vision.model || 'gemini-2.5-flash',
      extractedCount: vision.extractedCount || 0,
      autoFilledCount: vision.autoFilledCount || 0,
      generalNotes: vision.generalNotes || '',
      warnings: warningsList
    };

    uiState.manualEditorOpen = true;
    renderApp();

    const confCard = document.getElementById('conferenceSectionCard');
    if (confCard) confCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!matchedRound) {
      showToast('Leitura concluída! Selecione a pista antes de salvar.');
    } else if (hasActionable) {
      showToast('Grade preenchida! Revise os alertas.');
    } else {
      showToast('Leitura concluída! Confira e salve.');
    }
  } catch (err) {
    uiState.visionError = err?.message || 'Não foi possível analisar as imagens.';
    uiState.visionErrorDetail = formatTechnicalVisionError(err);
    renderApp();
  } finally {
    uiState.visionAnalyzing = false;
    renderApp();
  }
}

/* ==========================================================================
   TRANSIÇÕES DE CAMPEONATO (CRIAR, ENTRAR, CONTINUAR, SAIR)
   ========================================================================== */
async function enterActiveChampionship(code, { initialSnapshot = null, openInvite = false } = {}) {
  const safeCode = extractChampionshipCode(code);
  if (!safeCode) return;

  setActiveChampionshipCode(safeCode);
  updateBrowserUrlCode(safeCode);
  uiState.screen = 'championship';
  uiState.activeTab = 'home';
  uiState.statsSubTab = 'pilot';
  uiState.calendarEditMode = false;
  uiState.selectedParticipantId = null;
  uiState.selectedCircuitFilterId = '';
  uiState.roundDetailModalId = null;
  uiState.menuModalOpen = false;
  uiState.inviteModalOpen = openInvite;
  clearAllVisionPhotos();
  uiState.submitRoundId = '';
  uiState.detectedRoundAuto = false;
  uiState.detectedTrackName = '';
  uiState.showRoundSelectorOverride = false;
  uiState.fastestLapDriverId = '';
  uiState.fastestLapTime = '';
  uiState.fastestLapAlertType = '';
  uiState.visionSummary = null;
  uiState.visionError = '';
  uiState.manualEditorOpen = false;
  renderApp();

  const ok = await client.connect(safeCode, { initialSnapshot });
  if (!ok && client.current.status === 'not-found') {
    removeSessionForCode(safeCode);
    updateBrowserUrlCode('');
    uiState.screen = 'entry';
    showToast('Campeonato não encontrado.');
    renderApp();
  }
}

async function openJoinFlowWithCode(rawCode) {
  const code = extractChampionshipCode(rawCode);
  uiState.screen = 'join';
  uiState.joinFlow = {
    codeInput: rawCode || '',
    loading: Boolean(code),
    error: '',
    snapshot: null,
    selectedDriverId: '',
    photoName: '',
    submitting: false
  };
  renderApp();

  if (!code) {
    if (rawCode) {
      uiState.joinFlow.error = 'Código inválido. Use 6 letras/números ou cole o link.';
      renderApp();
    }
    return;
  }

  try {
    const snap = await client.fetchChampionshipByCode(code);
    uiState.joinFlow.loading = false;
    uiState.joinFlow.snapshot = snap;
    uiState.joinFlow.codeInput = code;
    renderApp();
  } catch (err) {
    uiState.joinFlow.loading = false;
    uiState.joinFlow.error = err?.message || 'Campeonato não encontrado.';
    renderApp();
  }
}

async function executeBackendMutation(type, data, successMsg) {
  try {
    const res = await client.sendCommand(type, data);
    if (successMsg) showToast(successMsg);
    return res || true;
  } catch (err) {
    showToast(err.message || 'Erro ao salvar alteração.');
    return null;
  }
}

/* ==========================================================================
   EVENTOS
   ========================================================================== */
function wireEvents() {
  document.querySelectorAll('.nav-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('headerCodeBtn').addEventListener('click', () => {
    uiState.inviteModalOpen = true;
    renderInviteModal();
  });

  document.getElementById('openInviteModalBtn').addEventListener('click', () => {
    uiState.inviteModalOpen = true;
    renderInviteModal();
  });

  document.getElementById('closeInviteModalBtn').addEventListener('click', () => {
    uiState.inviteModalOpen = false;
    renderInviteModal();
  });

  document.getElementById('openMenuModalBtn').addEventListener('click', () => {
    uiState.menuModalOpen = true;
    renderMenuModal();
  });

  document.getElementById('closeMenuModalBtn').addEventListener('click', () => {
    uiState.menuModalOpen = false;
    renderMenuModal();
  });

  document.getElementById('closeRoundModalBtn').addEventListener('click', () => {
    uiState.roundDetailModalId = null;
    renderRoundDetailModal();
  });

  document.getElementById('closeConfirmModalBtn').addEventListener('click', () => {
    closeConfirmModal(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (uiState.confirmModal.open) closeConfirmModal(false);
      else if (uiState.inviteModalOpen) { uiState.inviteModalOpen = false; renderInviteModal(); }
      else if (uiState.roundDetailModalId) { uiState.roundDetailModalId = null; renderRoundDetailModal(); }
      else if (uiState.menuModalOpen) { uiState.menuModalOpen = false; renderMenuModal(); }
    }
  });

  // Inputs controlados em tempo real (sem perder foco)
  document.addEventListener('input', (event) => {
    const target = event.target;
    if (target.id === 'createChampNameInput') {
      uiState.createFlow.name = target.value;
    } else if (target.id === 'createPhotoNameInput') {
      uiState.createFlow.photoName = target.value;
      const submitBtn = document.querySelector('#createFinishForm button[type="submit"]');
      if (submitBtn) {
        submitBtn.disabled = !uiState.createFlow.driverId || !target.value.trim() || uiState.createFlow.submitting;
      }
    } else if (target.id === 'joinCodeInput') {
      uiState.joinFlow.codeInput = target.value;
    } else if (target.id === 'joinPhotoNameInput') {
      uiState.joinFlow.photoName = target.value;
      const submitBtn = document.querySelector('#joinSeatForm button[type="submit"]');
      if (submitBtn) {
        submitBtn.disabled = !uiState.joinFlow.selectedDriverId || !target.value.trim() || uiState.joinFlow.submitting;
      }
    } else if (target.id === 'fastestLapTimeInput') {
      uiState.fastestLapTime = target.value;
      if (uiState.fastestLapDriverId) {
        const flRowIdx = uiState.manualRows.findIndex((r) => r.driverId === uiState.fastestLapDriverId);
        if (flRowIdx >= 0) {
          const data = getActiveData();
          const isHumanFl = Boolean((data?.participants || []).some((p) => p.driverId === uiState.fastestLapDriverId));
          if (isHumanFl) {
            uiState.manualRows[flRowIdx].bestLapTime = target.value;
            const humanInput = document.getElementById(`humanBestLap-${flRowIdx}`);
            if (humanInput && humanInput.value !== target.value) {
              humanInput.value = target.value;
            }
          }
        }
      }
      if (target.value.trim() && uiState.fastestLapDriverId) {
        const alertBanner = document.getElementById('fastestLapAlertBanner');
        const flCard = document.getElementById('fastestLapEditorCard');
        if (alertBanner) alertBanner.classList.add('hidden');
        if (flCard) flCard.classList.remove('has-alert');
      }
    } else if (target.dataset.humanBestLapIdx !== undefined) {
      const idx = Number(target.dataset.humanBestLapIdx);
      const row = uiState.manualRows[idx];
      if (row) {
        row.bestLapTime = target.value;
        if (uiState.fastestLapDriverId && row.driverId === uiState.fastestLapDriverId && row.status !== 'DSQ') {
          uiState.fastestLapTime = target.value;
          const flInput = document.getElementById('fastestLapTimeInput');
          if (flInput && flInput.value !== target.value) {
            flInput.value = target.value;
          }
          if (target.value.trim()) {
            const alertBanner = document.getElementById('fastestLapAlertBanner');
            const flCard = document.getElementById('fastestLapEditorCard');
            if (alertBanner) alertBanner.classList.add('hidden');
            if (flCard) flCard.classList.remove('has-alert');
          }
        }
      }
    }
  });

  document.addEventListener('click', async (event) => {
    if (event.target.id === 'confirmModalBackdrop') { closeConfirmModal(false); return; }
    if (event.target.id === 'inviteModalBackdrop') { uiState.inviteModalOpen = false; renderInviteModal(); return; }
    if (event.target.id === 'menuModalBackdrop') { uiState.menuModalOpen = false; renderMenuModal(); return; }
    if (event.target.id === 'roundModalBackdrop') { uiState.roundDetailModalId = null; renderRoundDetailModal(); return; }

    if (event.target.id === 'analyzeVisionBtn' || event.target.closest('#analyzeVisionBtn')) {
      await runGeminiVisionAnalysis();
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    switch (action) {
      case 'confirm-modal-yes':
        closeConfirmModal(true);
        break;
      case 'confirm-modal-no':
        closeConfirmModal(false);
        break;

      // === ENTRADA ===
      case 'go-create':
        uiState.screen = 'create';
        uiState.createFlow = {
          step: 1,
          name: '',
          fastestLapPointEnabled: true,
          selectedCircuitIds: [...OFFICIAL_SEASON_24_IDS],
          trackPickerExpanded: false,
          driverId: '',
          photoName: '',
          submitting: false,
          error: ''
        };
        renderApp();
        break;

      case 'go-join':
        uiState.screen = 'join';
        uiState.joinFlow = {
          codeInput: '',
          loading: false,
          error: '',
          snapshot: null,
          selectedDriverId: '',
          photoName: '',
          submitting: false
        };
        renderApp();
        break;

      case 'back-to-entry':
        uiState.screen = 'entry';
        updateBrowserUrlCode('');
        renderApp();
        break;

      case 'resume-championship':
        await enterActiveChampionship(actionEl.dataset.code);
        break;

      // === CRIAR CAMPEONATO ===
      case 'create-toggle-fl':
        uiState.createFlow.fastestLapPointEnabled = !uiState.createFlow.fastestLapPointEnabled;
        renderApp();
        break;

      case 'create-toggle-track-picker':
        uiState.createFlow.trackPickerExpanded = !uiState.createFlow.trackPickerExpanded;
        renderApp();
        break;

      case 'create-preset-24':
        uiState.createFlow.selectedCircuitIds = [...OFFICIAL_SEASON_24_IDS];
        renderApp();
        break;

      case 'create-preset-27':
        uiState.createFlow.selectedCircuitIds = CIRCUITS_CATALOG.map((c) => c.id);
        renderApp();
        break;

      case 'create-clear-tracks':
        uiState.createFlow.selectedCircuitIds = [];
        uiState.createFlow.trackPickerExpanded = true;
        renderApp();
        break;

      case 'create-randomize-tracks':
        if (uiState.createFlow.selectedCircuitIds.length >= 2) {
          uiState.createFlow.selectedCircuitIds = shuffleArrayFisherYates(
            uiState.createFlow.selectedCircuitIds
          );
          renderApp();
          showToast('Ordem das pistas randomizada!');
        }
        break;

      case 'create-toggle-track': {
        const cId = actionEl.dataset.circuitId;
        const list = uiState.createFlow.selectedCircuitIds;
        const idx = list.indexOf(cId);
        if (idx >= 0) list.splice(idx, 1);
        else list.push(cId);
        renderApp();
        break;
      }

      case 'create-move-track': {
        const idx = Number(actionEl.dataset.idx);
        const dir = Number(actionEl.dataset.dir);
        const list = uiState.createFlow.selectedCircuitIds;
        const target = idx + dir;
        if (idx >= 0 && target >= 0 && target < list.length) {
          [list[idx], list[target]] = [list[target], list[idx]];
          renderApp();
        }
        break;
      }

      case 'create-remove-track': {
        const idx = Number(actionEl.dataset.idx);
        uiState.createFlow.selectedCircuitIds.splice(idx, 1);
        renderApp();
        break;
      }

      case 'create-next-step':
        if (uiState.createFlow.selectedCircuitIds.length > 0) {
          uiState.createFlow.step = 2;
          uiState.createFlow.error = '';
          renderApp();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        break;

      case 'create-prev-step':
        uiState.createFlow.step = 1;
        renderApp();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;

      case 'create-select-driver':
        uiState.createFlow.driverId = actionEl.dataset.driverId;
        uiState.createFlow.error = '';
        renderApp();
        requestAnimationFrame(() => {
          document.getElementById('createPhotoNameInput')?.focus();
        });
        break;

      // === ENTRAR EM CAMPEONATO ===
      case 'join-reset-code':
        uiState.joinFlow.snapshot = null;
        uiState.joinFlow.selectedDriverId = '';
        uiState.joinFlow.error = '';
        updateBrowserUrlCode('');
        renderApp();
        break;

      case 'join-select-driver':
        uiState.joinFlow.selectedDriverId = actionEl.dataset.driverId;
        uiState.joinFlow.error = '';
        renderApp();
        requestAnimationFrame(() => {
          document.getElementById('joinPhotoNameInput')?.focus();
        });
        break;

      case 'join-reclaim-seat': {
        const snap = uiState.joinFlow.snapshot;
        const participant = snap?.participants?.find((p) => p.id === actionEl.dataset.participantId);
        if (!snap || !participant) break;
        const pName = participant.photoName || participant.name;
        const ok = await openConfirmModal({
          kicker: 'ASSENTO OCUPADO',
          title: `Entrar como ${pName}?`,
          message: `Este assento já pertence a ${pName}. Confirme se você está acessando em outro aparelho.`,
          confirmLabel: `Entrar como ${pName}`,
          danger: false
        });
        if (!ok) break;
        saveSessionForCode(snap.code, {
          name: snap.activeChampionship?.name,
          mode: 'participant',
          participantId: participant.id,
          driverId: participant.driverId,
          photoName: pName
        });
        await enterActiveChampionship(snap.code, { initialSnapshot: snap });
        showToast(`Conectado como ${pName}.`);
        break;
      }

      case 'join-as-visitor': {
        const snap = uiState.joinFlow.snapshot;
        if (!snap) break;
        saveSessionForCode(snap.code, {
          name: snap.activeChampionship?.name,
          mode: 'visitor',
          participantId: null,
          driverId: null,
          photoName: ''
        });
        await enterActiveChampionship(snap.code, { initialSnapshot: snap });
        break;
      }

      // === CONVITE & MENU ===
      case 'open-invite-from-menu':
        uiState.menuModalOpen = false;
        uiState.inviteModalOpen = true;
        renderApp();
        break;

      case 'open-menu-modal':
        uiState.menuModalOpen = true;
        renderMenuModal();
        break;

      case 'copy-invite-code': {
        const code = getActiveCode();
        const ok = await copyTextToClipboard(code);
        showToast(ok ? `Código ${code} copiado!` : `Código: ${code}`);
        break;
      }

      case 'copy-invite-link': {
        const url = buildInviteUrl(getActiveCode());
        const ok = await copyTextToClipboard(url);
        showToast(ok ? 'Link de convite copiado!' : url);
        break;
      }

      case 'copy-full-invite': {
        const code = getActiveCode();
        const url = buildInviteUrl(code);
        const text = `Entre no campeonato F1 25!\nCódigo: ${code}\nLink: ${url}`;
        const ok = await copyTextToClipboard(text);
        showToast(ok ? 'Convite copiado!' : `Código: ${code}`);
        break;
      }

      case 'switch-to-visitor': {
        const data = getActiveData();
        const code = getActiveCode();
        saveSessionForCode(code, {
          name: data?.activeChampionship?.name,
          mode: 'visitor',
          participantId: null,
          driverId: null,
          photoName: ''
        });
        uiState.menuModalOpen = false;
        renderApp();
        showToast('Modo Visitante ativado.');
        break;
      }

      case 'pick-seat-in-current': {
        const data = getActiveData();
        if (!data) break;
        uiState.menuModalOpen = false;
        uiState.screen = 'join';
        uiState.joinFlow = {
          codeInput: data.code,
          loading: false,
          error: '',
          snapshot: data,
          selectedDriverId: '',
          photoName: '',
          submitting: false
        };
        renderApp();
        break;
      }

      case 'switch-seat-to-existing': {
        const data = getActiveData();
        const p = data?.participants?.find((item) => item.id === actionEl.dataset.participantId);
        if (!data || !p) break;
        const pName = p.photoName || p.name;
        saveSessionForCode(data.code, {
          name: data.activeChampionship?.name,
          mode: 'participant',
          participantId: p.id,
          driverId: p.driverId,
          photoName: pName
        });
        uiState.selectedParticipantId = p.id;
        uiState.menuModalOpen = false;
        renderApp();
        showToast(`Perfil alterado para ${pName}.`);
        break;
      }

      case 'remove-participant': {
        const data = getActiveData();
        const pId = actionEl.dataset.participantId;
        const p = data?.participants?.find((item) => item.id === pId);
        const ok = await openConfirmModal({
          kicker: 'GRID',
          title: 'Liberar assento?',
          message: `Remover ${p?.photoName || p?.name || 'este jogador'} do assento atual?`,
          confirmLabel: 'Remover',
          danger: true
        });
        if (!ok) break;
        const removed = await executeBackendMutation(
          'remove-participant',
          { championshipId: data.activeChampionship?.id, participantId: pId },
          'Assento liberado.'
        );
        if (removed && getMyParticipantId(data) === pId) {
          saveSessionForCode(data.code, {
            name: data.activeChampionship?.name,
            mode: 'visitor',
            participantId: null,
            driverId: null,
            photoName: ''
          });
          renderApp();
        }
        break;
      }

      case 'leave-to-entry': {
        const ok = await openConfirmModal({
          kicker: 'CAMPEONATOS',
          title: 'Voltar para a tela inicial?',
          message: 'Você poderá retornar depois usando o atalho "Continuar" ou o código do campeonato.',
          confirmLabel: 'Trocar campeonato',
          danger: false
        });
        if (!ok) break;
        uiState.menuModalOpen = false;
        clearActiveChampionshipCode();
        updateBrowserUrlCode('');
        client.disconnect();
        uiState.screen = 'entry';
        renderApp();
        break;
      }

      case 'delete-championship': {
        const data = getActiveData();
        const code = getActiveCode();
        const ok = await openConfirmModal({
          kicker: 'AÇÃO IRREVERSÍVEL',
          title: 'Apagar campeonato?',
          message: `Todos os resultados, etapas e participantes de "${data?.activeChampionship?.name || code}" serão apagados permanentemente.`,
          confirmLabel: 'Apagar tudo',
          danger: true
        });
        if (!ok) break;
        const res = await executeBackendMutation('delete-championship', {}, 'Campeonato apagado.');
        if (res) {
          uiState.menuModalOpen = false;
          removeSessionForCode(code);
          updateBrowserUrlCode('');
          client.disconnect();
          uiState.screen = 'entry';
          renderApp();
        }
        break;
      }

      case 'retry-connect':
        await client.connect(getActiveCode());
        break;

      // === INÍCIO, CALENDÁRIO, ESTATÍSTICAS, RESULTADO ===
      case 'set-standings-tab':
        uiState.standingsTab = actionEl.dataset.stab;
        renderHomeView();
        break;

      case 'switch-tab':
        switchTab(actionEl.dataset.tab);
        break;

      case 'open-round-detail':
        uiState.roundDetailModalId = actionEl.dataset.roundId;
        renderRoundDetailModal();
        break;

      case 'jump-submit-round':
      case 'edit-round-result':
        uiState.roundDetailModalId = null;
        uiState.submitRoundId = actionEl.dataset.roundId;
        uiState.detectedRoundAuto = false;
        uiState.detectedTrackName = '';
        uiState.showRoundSelectorOverride = true;
        uiState.visionSummary = null;
        uiState.visionError = '';
        uiState.manualEditorOpen = action === 'edit-round-result';
        syncManualRowsWithRound(true);
        switchTab('submit');
        break;

      case 'delete-round-result': {
        const data = getActiveData();
        const roundId = actionEl.dataset.roundId;
        const round = data?.rounds?.find((r) => r.id === roundId);
        const ok = await openConfirmModal({
          kicker: 'RESULTADO OFICIAL',
          title: 'Apagar resultado desta etapa?',
          message: `O resultado da Etapa ${round?.roundNumber || ''} (${getCircuitLabel(round?.circuit)}) será apagado e a classificação será recalculada.`,
          confirmLabel: 'Apagar resultado',
          danger: true
        });
        if (!ok) break;
        const deleted = await executeBackendMutation(
          'delete-round-result',
          { championshipId: data.activeChampionship?.id, roundId },
          'Resultado apagado.'
        );
        if (deleted) {
          uiState.roundDetailModalId = null;
          renderApp();
        }
        break;
      }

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
            'Ordem atualizada.'
          );
        }
        break;
      }

      case 'remove-round': {
        const data = getActiveData();
        const roundId = actionEl.dataset.roundId;
        const round = data.rounds.find((r) => r.id === roundId);
        const ok = await openConfirmModal({
          kicker: 'CALENDÁRIO',
          title: 'Excluir etapa?',
          message: `Remover Etapa ${round?.roundNumber || ''} (${getCircuitLabel(round?.circuit)}) do calendário?`,
          confirmLabel: 'Excluir',
          danger: true
        });
        if (!ok) break;
        await executeBackendMutation(
          'remove-round',
          { championshipId: data.activeChampionship?.id, roundId },
          'Etapa removida.'
        );
        break;
      }

      case 'set-stats-subtab':
        uiState.statsSubTab = actionEl.dataset.subtab === 'general' ? 'general' : 'pilot';
        renderStatsView();
        break;

      case 'select-stats-participant':
        uiState.selectedParticipantId = actionEl.dataset.participantId;
        renderStatsView();
        break;

      case 'set-evolution-mode':
        uiState.evolutionChartMode = actionEl.dataset.mode;
        renderStatsView();
        break;

      case 'remove-vision-photo':
        removeVisionPhotoAt(Number(actionEl.dataset.idx));
        break;

      case 'toggle-round-override':
        uiState.showRoundSelectorOverride = true;
        renderSubmitView();
        break;

      case 'toggle-manual-editor':
        uiState.manualEditorOpen = !uiState.manualEditorOpen;
        if (uiState.manualEditorOpen) {
          if (!uiState.visionSummary) {
            uiState.showRoundSelectorOverride = true;
          }
          syncManualRowsWithRound(false);
        }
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

      case 'dismiss-all-row-warnings':
        uiState.manualRows.forEach((r) => {
          r.needsReview = false;
          r.warningMessages = [];
        });
        renderSubmitView();
        break;

      default:
        break;
    }
  });

  document.addEventListener('change', async (event) => {
    const target = event.target;

    if (target.id === 'unifiedGalleryInput' || target.id === 'unifiedCameraInput') {
      if (target.files?.length) {
        await handleUnifiedFilesSelected(target.files);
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
      uiState.detectedRoundAuto = false;
      uiState.visionError = '';
      if (!uiState.visionSummary) {
        syncManualRowsWithRound(true);
      }
      renderSubmitView();
      return;
    }

    if (target.id === 'fastestLapDriverSelect') {
      const selectedDriverId = target.value || '';
      uiState.fastestLapDriverId = selectedDriverId;
      const data = getActiveData();
      const humanIds = new Set((data?.participants || []).map((p) => p.driverId));
      uiState.manualRows.forEach((r) => {
        r.fastestLap = Boolean(selectedDriverId && r.driverId === selectedDriverId && r.status !== 'DSQ');
      });
      if (selectedDriverId && humanIds.has(selectedDriverId)) {
        const selectedRow = uiState.manualRows.find((r) => r.driverId === selectedDriverId);
        if (selectedRow) {
          if (String(selectedRow.bestLapTime || '').trim()) {
            uiState.fastestLapTime = String(selectedRow.bestLapTime).trim();
          } else if (String(uiState.fastestLapTime || '').trim()) {
            selectedRow.bestLapTime = String(uiState.fastestLapTime).trim();
          }
        }
      }
      renderSubmitView();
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
        'Data atualizada.'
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
        const otherRow = uiState.manualRows.find((r, i) => i !== idx && r.driverId === newDriverId);
        const prevBestLap = row.bestLapTime || '';
        if (otherRow) {
          otherRow.driverId = row.driverId;
          row.bestLapTime = otherRow.bestLapTime || '';
          otherRow.bestLapTime = prevBestLap;
        } else {
          row.bestLapTime = '';
        }
        row.driverId = newDriverId;
        row.needsReview = false;
        row.warningMessages = [];
      } else if (field === 'status') {
        row.status = target.value;
        if (row.status === 'DSQ') {
          row.fastestLap = false;
          if (uiState.fastestLapDriverId === row.driverId) {
            uiState.fastestLapDriverId = '';
          }
        }
        row.needsReview = false;
      } else if (field === 'fastestLap') {
        const checked = target.checked;
        uiState.fastestLapDriverId = checked ? row.driverId : '';
        uiState.manualRows.forEach((r, i) => {
          r.fastestLap = i === idx ? checked : false;
        });
        if (checked) {
          const data = getActiveData();
          const isHumanFl = Boolean((data?.participants || []).some((p) => p.driverId === row.driverId));
          if (isHumanFl) {
            if (String(row.bestLapTime || '').trim()) {
              uiState.fastestLapTime = String(row.bestLapTime).trim();
            } else if (String(uiState.fastestLapTime || '').trim()) {
              row.bestLapTime = String(uiState.fastestLapTime).trim();
            }
          }
        }
      }
      renderSubmitView();
    }
  });

  document.addEventListener('submit', async (event) => {
    const form = event.target;

    if (form.id === 'createFinishForm') {
      event.preventDefault();
      const cf = uiState.createFlow;
      if (cf.submitting) return;
      const photoName = cf.photoName.trim();
      if (!cf.driverId || !photoName) {
        cf.error = 'Escolha um piloto e informe seu nome exato nas fotos.';
        renderApp();
        return;
      }
      cf.submitting = true;
      cf.error = '';
      renderApp();

      try {
        const res = await client.createChampionship({
          name: cf.name.trim() || 'Campeonato F1 25',
          season: 2025,
          fastestLapPointEnabled: cf.fastestLapPointEnabled,
          circuitIds: cf.selectedCircuitIds,
          creator: {
            driverId: cf.driverId,
            photoName
          }
        });
        saveSessionForCode(res.code, {
          name: res.state?.activeChampionship?.name || 'Campeonato F1 25',
          mode: 'participant',
          participantId: res.creatorParticipantId,
          driverId: cf.driverId,
          photoName
        });
        await enterActiveChampionship(res.code, {
          initialSnapshot: res.state,
          openInvite: true
        });
        showToast(`Campeonato criado! Código: ${res.code}`);
      } catch (err) {
        cf.submitting = false;
        cf.error = err?.message || 'Não foi possível criar o campeonato.';
        renderApp();
      }
      return;
    }

    if (form.id === 'joinCodeForm') {
      event.preventDefault();
      await openJoinFlowWithCode(uiState.joinFlow.codeInput);
      return;
    }

    if (form.id === 'joinSeatForm') {
      event.preventDefault();
      const jf = uiState.joinFlow;
      if (jf.submitting || !jf.snapshot) return;
      const photoName = jf.photoName.trim();
      if (!jf.selectedDriverId || !photoName) {
        jf.error = 'Escolha um piloto livre e digite seu nome exato nas fotos.';
        renderApp();
        return;
      }
      jf.submitting = true;
      jf.error = '';
      renderApp();

      try {
        const res = await client.sendCommand(
          'upsert-participant',
          {
            championshipId: jf.snapshot.activeChampionship?.id,
            driverId: jf.selectedDriverId,
            photoName,
            name: photoName
          },
          { useOptimisticVersion: false, codeOverride: jf.snapshot.code }
        );
        const participantId = res?.extra?.participantId || null;
        saveSessionForCode(jf.snapshot.code, {
          name: res?.state?.activeChampionship?.name || jf.snapshot.activeChampionship?.name,
          mode: 'participant',
          participantId,
          driverId: jf.selectedDriverId,
          photoName
        });
        await enterActiveChampionship(jf.snapshot.code, {
          initialSnapshot: res?.state || jf.snapshot
        });
        showToast(`Bem-vindo ao grid, ${photoName}!`);
      } catch (err) {
        jf.submitting = false;
        jf.error = err?.message || 'Não foi possível reservar este assento.';
        renderApp();
      }
      return;
    }

    if (form.id === 'updateMySeatForm') {
      event.preventDefault();
      const data = getActiveData();
      const profile = getUserProfile(data);
      if (!data || !profile.participant) return;
      const fd = new FormData(form);
      const photoName = String(fd.get('photoName') || '').trim();
      const driverId = String(fd.get('driverId') || '').trim();
      const res = await executeBackendMutation(
        'upsert-participant',
        {
          championshipId: data.activeChampionship?.id,
          participantId: profile.participant.id,
          driverId,
          photoName,
          name: photoName
        },
        'Assento atualizado.'
      );
      if (res) {
        saveSessionForCode(data.code, {
          name: data.activeChampionship?.name,
          mode: 'participant',
          participantId: profile.participant.id,
          driverId,
          photoName
        });
        uiState.menuModalOpen = false;
        renderApp();
      }
      return;
    }

    if (form.id === 'renameChampionshipForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      const newName = String(fd.get('name') || '').trim();
      const res = await executeBackendMutation(
        'update-championship',
        {
          championshipId: data.activeChampionship?.id,
          name: newName,
          season: data.activeChampionship?.season || 2025,
          status: data.activeChampionship?.status || 'ACTIVE'
        },
        'Nome atualizado.'
      );
      if (res) {
        saveSessionForCode(data.code, { name: newName });
        renderApp();
      }
      return;
    }

    if (form.id === 'addRoundForm') {
      event.preventDefault();
      const data = getActiveData();
      const fd = new FormData(form);
      const res = await executeBackendMutation(
        'add-round',
        {
          championshipId: data.activeChampionship?.id,
          circuitId: fd.get('circuitId'),
          raceDate: fd.get('raceDate') || null
        },
        'Etapa adicionada.'
      );
      if (res) form.reset();
      return;
    }

    if (form.id === 'manualResultForm') {
      event.preventDefault();
      const data = getActiveData();
      const targetRound = data.rounds.find((r) => r.id === uiState.submitRoundId) || null;
      if (!targetRound) {
        showToast('Selecione a pista da corrida antes de salvar.');
        return;
      }

      if (isOverwritingConfirmedRace(targetRound)) {
        const confirmed = await openConfirmModal({
          kicker: 'SOBRESCREVER RESULTADO',
          title: 'Substituir resultado já salvo?',
          message: `A Etapa ${targetRound.roundNumber} (${getCircuitLabel(targetRound.circuit)}) já possui resultado confirmado. Deseja sobrescrever com esta nova grade?`,
          confirmLabel: 'Sobrescrever',
          danger: true
        });
        if (!confirmed) return;
      }

      const flDriverId = uiState.fastestLapDriverId || '';
      const flTimeValue = uiState.fastestLapTime.trim() || null;
      const humanDriverIds = new Set((data.participants || []).map((p) => p.driverId));

      const positionsPayload = uiState.manualRows.map((r, idx) => {
        const isFl = Boolean(flDriverId && r.driverId === flDriverId && r.status !== 'DSQ');
        const isHuman = humanDriverIds.has(r.driverId);
        const humanBestLap = isHuman
          ? (String(r.bestLapTime || '').trim() || (isFl ? flTimeValue : null))
          : null;
        return {
          driverId: r.driverId,
          qualifyingPosition: null,
          finishPosition: idx + 1,
          status: r.status || 'FINISHED',
          fastestLap: isFl,
          fastestLapTime: isFl ? (flTimeValue || humanBestLap || null) : null,
          bestLapTime: humanBestLap
        };
      });

      const saved = await executeBackendMutation(
        'save-round-result',
        {
          championshipId: data.activeChampionship?.id,
          roundId: targetRound.id,
          sessionMode: 'FULL',
          submittedBy: getEffectiveActorName(data.code, data.participants, data.drivers),
          positions: positionsPayload
        },
        'Resultado oficial salvo!'
      );

      if (saved) {
        clearAllVisionPhotos();
        uiState.visionSummary = null;
        uiState.visionError = '';
        uiState.detectedRoundAuto = false;
        uiState.detectedTrackName = '';
        uiState.showRoundSelectorOverride = false;
        uiState.fastestLapDriverId = '';
        uiState.fastestLapTime = '';
        uiState.fastestLapAlertType = '';
        uiState.manualEditorOpen = false;
        renderSubmitView();
      }
    }
  });
}

// Ponte nativa para o botão Voltar do Android (Capacitor MainActivity)
window.F125Navigation = {
  back() {
    if (uiState.confirmModal.open) { closeConfirmModal(false); return true; }
    if (uiState.inviteModalOpen) { uiState.inviteModalOpen = false; renderInviteModal(); return true; }
    if (uiState.roundDetailModalId) { uiState.roundDetailModalId = null; renderRoundDetailModal(); return true; }
    if (uiState.menuModalOpen) { uiState.menuModalOpen = false; renderMenuModal(); return true; }
    if (uiState.screen === 'create') {
      if (uiState.createFlow.step === 2) {
        uiState.createFlow.step = 1;
        renderApp();
        return true;
      }
      uiState.screen = 'entry';
      renderApp();
      return true;
    }
    if (uiState.screen === 'join') {
      if (uiState.joinFlow.snapshot) {
        uiState.joinFlow.snapshot = null;
        renderApp();
        return true;
      }
      uiState.screen = 'entry';
      renderApp();
      return true;
    }
    if (uiState.screen === 'championship' && uiState.activeTab !== 'home') {
      switchTab('home');
      return true;
    }
    return false;
  }
};

client.subscribe(({ state, event }) => {
  if (event?.type === 'championship-deleted') {
    const oldCode = getActiveCode();
    if (oldCode) removeSessionForCode(oldCode);
    updateBrowserUrlCode('');
    client.disconnect();
    uiState.screen = 'entry';
    showToast('Este campeonato foi apagado.');
    renderApp();
    return;
  }

  if (state?.code && state?.activeChampionship?.name) {
    saveSessionForCode(state.code, { name: state.activeChampionship.name });
  }

  if (event?.type === 'round-result-saved') {
    syncManualRowsWithRound(true);
  }
  renderApp();
});

async function bootstrap() {
  wireEvents();

  // 1. Verifica link de convite (?code=XXXXXX) na URL
  const urlCode = typeof window !== 'undefined'
    ? extractChampionshipCode(new URLSearchParams(window.location.search).get('code') || '')
    : '';

  if (urlCode) {
    const saved = getSavedSessionForCode(urlCode);
    if (saved) {
      await enterActiveChampionship(urlCode);
    } else {
      await openJoinFlowWithCode(urlCode);
    }
    return;
  }

  // 2. Verifica campeonato ativo salvo no aparelho
  const activeCode = getActiveChampionshipCode();
  if (activeCode) {
    await enterActiveChampionship(activeCode);
    return;
  }

  // 3. Caso contrário, exibe a Tela de Entrada enxuta
  uiState.screen = 'entry';
  renderApp();
}

bootstrap();
