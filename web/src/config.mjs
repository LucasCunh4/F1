// Configuração de conectividade e estado local do aparelho (campeonato ativo + assento do jogador).
// Nenhum resultado oficial é armazenado em localStorage (a fonte oficial é o SQLite no Durable Object).

export const PRODUCTION_API_URL = 'https://f1.lucas260802.workers.dev';

const ACTIVE_CODE_KEY = 'f125.client.activeCode.v2';
const SESSIONS_MAP_KEY = 'f125.client.sessionsByCode.v2';

export function isNativeAndroidRuntime() {
  if (typeof window === 'undefined') return false;
  const { protocol, hostname, port } = window.location;
  return (
    Boolean(window.Capacitor?.isNativePlatform?.()) ||
    (protocol === 'https:' && hostname === 'localhost' && !port)
  );
}

/**
 * Base HTTP da API:
 * - No navegador web: '' (caminhos relativos na própria origem).
 * - No APK Android empacotado (Capacitor): 'https://f1.lucas260802.workers.dev'.
 */
export function getApiBaseUrl() {
  if (typeof window === 'undefined') return '';
  const externalConfig = window.F125ServerConfig || {};
  if (typeof externalConfig.serverUrl === 'string' && externalConfig.serverUrl.trim()) {
    return externalConfig.serverUrl.trim().replace(/\/+$/, '');
  }
  if (isNativeAndroidRuntime()) {
    return PRODUCTION_API_URL;
  }
  return '';
}

export function getWebSocketUrl(code) {
  const safeCode = encodeURIComponent(String(code || '').trim().toUpperCase());
  const apiBase = getApiBaseUrl();
  if (apiBase) {
    return `${apiBase.replace(/^http/i, 'ws')}/v1/ws?code=${safeCode}`;
  }
  if (typeof window !== 'undefined' && ['http:', 'https:'].includes(window.location.protocol)) {
    return `${window.location.origin.replace(/^http/i, 'ws')}/v1/ws?code=${safeCode}`;
  }
  return `${PRODUCTION_API_URL.replace(/^http/i, 'ws')}/v1/ws?code=${safeCode}`;
}

export function buildInviteUrl(code) {
  const safeCode = extractChampionshipCode(code);
  if (!safeCode) return PRODUCTION_API_URL;
  if (!isNativeAndroidRuntime() && typeof window !== 'undefined' && ['http:', 'https:'].includes(window.location.protocol)) {
    return `${window.location.origin}/?code=${safeCode}`;
  }
  return `${PRODUCTION_API_URL}/?code=${safeCode}`;
}

export function extractChampionshipCode(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';
  const urlMatch = input.match(/[?&]code=([A-Za-z0-9]+)/i);
  const candidate = urlMatch
    ? urlMatch[1]
    : input.replace(/^#/, '').replace(/[^A-Za-z0-9]/g, '');
  const upper = candidate.toUpperCase();
  return /^[A-Z0-9]{6}$/.test(upper) ? upper : '';
}

/* ==========================================================================
   CAMPEONATO ATIVO E HISTÓRICO DE SESSÕES NO APARELHO (LOCALSTORAGE)
   ========================================================================== */
function readSessionsMap() {
  try {
    const raw = localStorage.getItem(SESSIONS_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeSessionsMap(map) {
  try {
    localStorage.setItem(SESSIONS_MAP_KEY, JSON.stringify(map));
  } catch {}
}

export function getActiveChampionshipCode() {
  try {
    return extractChampionshipCode(localStorage.getItem(ACTIVE_CODE_KEY) || '');
  } catch {
    return '';
  }
}

export function setActiveChampionshipCode(code) {
  const safe = extractChampionshipCode(code);
  try {
    if (safe) localStorage.setItem(ACTIVE_CODE_KEY, safe);
    else localStorage.removeItem(ACTIVE_CODE_KEY);
  } catch {}
  return safe;
}

export function clearActiveChampionshipCode() {
  try {
    localStorage.removeItem(ACTIVE_CODE_KEY);
  } catch {}
}

export function getSavedSessionForCode(code) {
  const safe = extractChampionshipCode(code);
  if (!safe) return null;
  const map = readSessionsMap();
  return map[safe] || null;
}

export function saveSessionForCode(code, patch = {}) {
  const safe = extractChampionshipCode(code);
  if (!safe) return null;
  const map = readSessionsMap();
  const prev = map[safe] || {};
  const next = {
    code: safe,
    name: patch.name !== undefined ? String(patch.name || 'Campeonato F1 25').slice(0, 64) : (prev.name || 'Campeonato F1 25'),
    mode: patch.mode !== undefined ? patch.mode : (prev.mode || 'visitor'),
    participantId: patch.participantId !== undefined ? patch.participantId : (prev.participantId || null),
    driverId: patch.driverId !== undefined ? patch.driverId : (prev.driverId || null),
    photoName: patch.photoName !== undefined ? String(patch.photoName || '').slice(0, 40) : (prev.photoName || ''),
    updatedAt: Date.now()
  };
  map[safe] = next;
  writeSessionsMap(map);
  return next;
}

export function removeSessionForCode(code) {
  const safe = extractChampionshipCode(code);
  if (!safe) return;
  const map = readSessionsMap();
  delete map[safe];
  writeSessionsMap(map);
  if (getActiveChampionshipCode() === safe) {
    clearActiveChampionshipCode();
  }
}

export function getRecentChampionships(limit = 4) {
  const map = readSessionsMap();
  return Object.values(map)
    .filter((entry) => entry && extractChampionshipCode(entry.code))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, limit);
}

export function resolveActiveUserProfile(code, participants = [], drivers = []) {
  const saved = getSavedSessionForCode(code);
  if (!saved) {
    return { mode: 'unset', participant: null, driver: null };
  }
  if (saved.mode === 'visitor') {
    return { mode: 'visitor', participant: null, driver: null };
  }
  const participant =
    participants.find((p) => p.id === saved.participantId) ||
    participants.find((p) => p.driverId === saved.driverId) ||
    null;

  if (!participant) {
    return { mode: 'visitor', participant: null, driver: null };
  }

  const driver =
    participant.driver ||
    drivers.find((d) => d.id === participant.driverId) ||
    null;

  return {
    mode: 'participant',
    participant,
    driver
  };
}

export function getEffectiveActorName(code, participants = [], drivers = []) {
  const resolved = resolveActiveUserProfile(code, participants, drivers);
  if (resolved.mode === 'participant' && resolved.participant) {
    return String(resolved.participant.photoName || resolved.participant.name || '').slice(0, 60) || null;
  }
  return 'Visitante';
}
