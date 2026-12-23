// Configuração de conectividade com o backend Cloudflare Worker (SQLite Durable Object).
// No navegador web servido pelo próprio Worker, utiliza automaticamente a mesma origem.
// No APK Android (origem https://localhost), utiliza a URL pública do Worker configurada.

const SERVER_OVERRIDE_KEY = 'f125.client.serverUrlOverride.v1';
const ACTOR_NAME_KEY = 'f125.client.actorLabel.v1';

function detectDefaultServerUrl() {
  if (typeof window === 'undefined') return '';
  const externalConfig = window.F125ServerConfig || {};
  if (typeof externalConfig.serverUrl === 'string' && externalConfig.serverUrl.trim()) {
    return externalConfig.serverUrl.trim().replace(/\/+$/, '');
  }
  try {
    const saved = localStorage.getItem(SERVER_OVERRIDE_KEY);
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch {
    // Sem acesso a localStorage
  }

  const { protocol, hostname, origin } = window.location;
  // No contêiner Capacitor Android a origem local é https://localhost (sem backend local embutido).
  const isCapacitorWebView =
    (protocol === 'https:' && hostname === 'localhost' && !window.location.port) ||
    Boolean(window.Capacitor?.isNativePlatform?.());

  if (isCapacitorWebView) {
    return '';
  }

  if (protocol === 'http:' || protocol === 'https:') {
    return origin.replace(/\/+$/, '');
  }

  return '';
}

export function getServerBaseUrl() {
  return detectDefaultServerUrl();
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
