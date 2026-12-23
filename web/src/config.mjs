// Configuração de conectividade, perfil local do participante e estado do Modo Organizador.
// No navegador web servido pelo próprio Worker, utiliza caminhos relativos na mesma origem.
// No APK Android empacotado (Capacitor / https://localhost), utiliza automaticamente a URL de produção.

export const PRODUCTION_API_URL = 'https://f1.lucas260802.workers.dev';

const SERVER_OVERRIDE_KEY = 'f125.client.serverUrlOverride.v1';
const ACTOR_NAME_KEY = 'f125.client.actorLabel.v1';
const USER_PROFILE_KEY = 'f125.client.userProfile.v1';
const ADMIN_PIN_KEY = 'f125.client.adminPin.v1';

export function isNativeAndroidRuntime() {
  if (typeof window === 'undefined') return false;
  const { protocol, hostname, port } = window.location;
  return (
    Boolean(window.Capacitor?.isNativePlatform?.()) ||
    (protocol === 'https:' && hostname === 'localhost' && !port)
  );
}

export function getServerBaseUrlOverride() {
  try {
    const saved = localStorage.getItem(SERVER_OVERRIDE_KEY);
    return saved && saved.trim() ? saved.trim().replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

/**
 * Retorna a base HTTP para requisições da API:
 * - '' (caminhos relativos) quando aberto no navegador web sem override;
 * - 'https://f1.lucas260802.workers.dev' quando empacotado no Android (Capacitor);
 * - URL customizada caso configurada explicitamente pelo usuário ou window.F125ServerConfig.
 */
export function getApiBaseUrl() {
  if (typeof window === 'undefined') return '';
  const externalConfig = window.F125ServerConfig || {};
  if (typeof externalConfig.serverUrl === 'string' && externalConfig.serverUrl.trim()) {
    return externalConfig.serverUrl.trim().replace(/\/+$/, '');
  }
  const savedOverride = getServerBaseUrlOverride();
  if (savedOverride) {
    return savedOverride;
  }
  if (isNativeAndroidRuntime()) {
    return PRODUCTION_API_URL;
  }
  // No navegador web, mantém caminhos relativos na mesma origem.
  return '';
}

export function getServerBaseUrl() {
  const apiBase = getApiBaseUrl();
  if (apiBase) return apiBase;
  if (typeof window !== 'undefined' && ['http:', 'https:'].includes(window.location.protocol)) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return PRODUCTION_API_URL;
}

export function getWebSocketUrl() {
  const apiBase = getApiBaseUrl();
  if (apiBase) {
    return `${apiBase.replace(/^http/i, 'ws')}/v1/ws`;
  }
  if (typeof window !== 'undefined' && ['http:', 'https:'].includes(window.location.protocol)) {
    return `${window.location.origin.replace(/^http/i, 'ws')}/v1/ws`;
  }
  return `${PRODUCTION_API_URL.replace(/^http/i, 'ws')}/v1/ws`;
}

export function setServerBaseUrlOverride(rawUrl) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    try {
      localStorage.removeItem(SERVER_OVERRIDE_KEY);
    } catch {}
    return '';
  }
  const parsed = new URL(cleaned);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Use um endereço iniciando com https:// (ou http:// em rede local).');
  }
  const origin = parsed.origin;
  // Se no navegador web o usuário informou a própria origem, limpa override para manter caminhos relativos
  if (!isNativeAndroidRuntime() && typeof window !== 'undefined' && origin === window.location.origin) {
    try {
      localStorage.removeItem(SERVER_OVERRIDE_KEY);
    } catch {}
    return '';
  }
  // Se no APK Android o usuário informou a URL padrão de produção, limpa override redundante
  if (isNativeAndroidRuntime() && origin === PRODUCTION_API_URL) {
    try {
      localStorage.removeItem(SERVER_OVERRIDE_KEY);
    } catch {}
    return '';
  }
  try {
    localStorage.setItem(SERVER_OVERRIDE_KEY, origin);
  } catch {}
  return origin;
}

export function getClientActorLabel() {
  try {
    return localStorage.getItem(ACTOR_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function setClientActorLabel(name) {
  const cleaned = String(name || '').trim().slice(0, 40);
  try {
    if (cleaned) localStorage.setItem(ACTOR_NAME_KEY, cleaned);
    else localStorage.removeItem(ACTOR_NAME_KEY);
  } catch {}
  return cleaned;
}

/* ==========================================================================
   PERFIL DO PARTICIPANTE (LOCALSTORAGE DO DISPOSITIVO)
   ========================================================================== */
export function getSavedUserProfile() {
  try {
    const raw = localStorage.getItem(USER_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.mode === 'visitor') {
      return { mode: 'visitor' };
    }
    if (parsed.mode === 'participant' && (parsed.participantId || parsed.driverId)) {
      return {
        mode: 'participant',
        participantId: parsed.participantId || null,
        driverId: parsed.driverId || null,
        name: typeof parsed.name === 'string' ? parsed.name.slice(0, 40) : ''
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveUserProfileParticipant(participant) {
  if (!participant) return null;
  const payload = {
    mode: 'participant',
    participantId: participant.id,
    driverId: participant.driverId,
    name: String(participant.name || '').slice(0, 40)
  };
  try {
    localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(payload));
  } catch {}
  return payload;
}

export function saveUserProfileVisitor() {
  const payload = { mode: 'visitor' };
  try {
    localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(payload));
  } catch {}
  return payload;
}

export function clearSavedUserProfile() {
  try {
    localStorage.removeItem(USER_PROFILE_KEY);
  } catch {}
}

export function resolveActiveUserProfile(participants = [], drivers = []) {
  const saved = getSavedUserProfile();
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
    return {
      mode: 'participant-missing',
      savedName: saved.name || '',
      participant: null,
      driver: null
    };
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

export function getEffectiveActorName(participants = [], drivers = []) {
  const resolved = resolveActiveUserProfile(participants, drivers);
  if (resolved.mode === 'participant' && resolved.participant) {
    const code = resolved.driver?.code ? ` (${resolved.driver.code})` : '';
    return `${resolved.participant.name}${code}`.slice(0, 60);
  }
  const manualLabel = getClientActorLabel();
  if (manualLabel) return manualLabel;
  if (resolved.mode === 'visitor') return 'Visitante';
  return null;
}

/* ==========================================================================
   MODO ORGANIZADOR (PIN VALIDADO PELO BACKEND)
   ========================================================================== */
export function getStoredAdminPin() {
  try {
    return (localStorage.getItem(ADMIN_PIN_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredAdminPin(pin) {
  const cleaned = String(pin || '').trim();
  try {
    if (cleaned) localStorage.setItem(ADMIN_PIN_KEY, cleaned);
    else localStorage.removeItem(ADMIN_PIN_KEY);
  } catch {}
  return cleaned;
}

export function clearStoredAdminPin() {
  try {
    localStorage.removeItem(ADMIN_PIN_KEY);
  } catch {}
}

export function isAdminUnlocked() {
  return Boolean(getStoredAdminPin());
}
