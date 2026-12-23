// Módulo de sincronização em tempo real (WebSocket + fallback HTTP REST).
// O banco SQLite no Durable Object é a única fonte oficial de verdade.
// Nenhum resultado oficial é gravado ou lido de localStorage.

import {
  getApiBaseUrl,
  getServerBaseUrl,
  getWebSocketUrl,
  getEffectiveActorName,
  getStoredAdminPin,
  clearStoredAdminPin
} from './config.mjs';

const PROTOCOL_VERSION = 1;

const ADMIN_PROTECTED_COMMANDS = new Set([
  'create-championship',
  'select-championship',
  'update-championship',
  'upsert-participant',
  'remove-participant',
  'add-round',
  'update-round',
  'reorder-rounds',
  'remove-round',
  'delete-round-result'
]);

function createUid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createRealtimeClient() {
  let socket = null;
  let officialState = null;
  let connectionStatus = 'idle'; // 'idle' | 'connecting' | 'connected' | 'http-ready' | 'reconnecting' | 'offline'
  let lastError = '';
  let epoch = 0;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  const pendingCommands = new Map();
  const listeners = new Set();

  function notify(event = null) {
    const snapshot = {
      state: officialState,
      status: connectionStatus,
      error: lastError,
      serverUrl: getServerBaseUrl(),
      event
    };
    listeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch (err) {
        console.error('Erro em listener de estado:', err);
      }
    });
  }

  function applyIncomingState(nextState, event = null) {
    if (!nextState) return;
    if (
      !officialState ||
      nextState.version >= officialState.version ||
      nextState.activeChampionship?.id !== officialState.activeChampionship?.id
    ) {
      officialState = nextState;
    }
    notify(event);
  }

  function rejectAllPending(message) {
    pendingCommands.forEach((job) => {
      clearTimeout(job.timer);
      job.reject(new Error(message));
    });
    pendingCommands.clear();
  }

  async function fetchJson(
    path,
    { method = 'GET', body = null, timeoutMs = 12000, adminPin = null, includeStoredAdminPin = false } = {}
  ) {
    const base = getApiBaseUrl();
    const url = `${base}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const headers = {};
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const effectivePin = adminPin !== null && adminPin !== undefined
      ? String(adminPin).trim()
      : (includeStoredAdminPin ? getStoredAdminPin() : '');
    if (effectivePin) {
      headers['X-Admin-Pin'] = effectivePin;
    }

    try {
      const response = await fetch(url, {
        method,
        cache: 'no-store',
        signal: controller.signal,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        body: body !== null && body !== undefined ? JSON.stringify(body) : undefined
      });
      const rawText = await response.text();
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        const parseErr = new Error('Resposta inesperada do servidor. Tente novamente em instantes.');
        parseErr.code = 'NON_JSON_RESPONSE';
        parseErr.httpStatus = response.status;
        parseErr.upstreamMessage = rawText.replace(/\s+/g, ' ').slice(0, 200) || `HTTP ${response.status} sem JSON`;
        throw parseErr;
      }
      if (!response.ok) {
        if (data?.state) {
          applyIncomingState(data.state);
        }
        if (
          includeStoredAdminPin &&
          (data?.code === 'ADMIN_PIN_INVALID' || data?.code === 'ADMIN_PIN_REQUIRED')
        ) {
          clearStoredAdminPin();
        }
        const err = new Error(data?.message || 'Falha na comunicação com o servidor.');
        err.code = data?.code || 'HTTP_ERROR';
        err.httpStatus = response.status;
        err.upstreamStatus = data?.upstreamStatus ?? null;
        err.model = data?.model ?? null;
        err.upstreamMessage = data?.upstreamMessage ?? null;
        err.attemptedModels = Array.isArray(data?.attemptedModels) ? data.attemptedModels : null;
        throw err;
      }
      return data;
    } catch (err) {
      if (err?.name === 'AbortError') {
        const timeoutErr = new Error('Tempo limite excedido aguardando o servidor. Verifique sua conexão e tente novamente.');
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      if (err?.code) throw err;
      throw new Error(err?.message || 'Falha de rede ao comunicar com o servidor Cloudflare Workers.');
    } finally {
      clearTimeout(timeout);
    }
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (reconnectAttempts >= 6) {
      connectionStatus = officialState ? 'http-ready' : 'offline';
      notify();
      return;
    }
    reconnectAttempts += 1;
    connectionStatus = 'reconnecting';
    notify();
    const delay = Math.min(6000, 500 * (2 ** (reconnectAttempts - 1)));
    reconnectTimer = setTimeout(() => {
      connect();
    }, delay);
  }

  async function connect() {
    const generation = ++epoch;
    clearTimeout(reconnectTimer);
    rejectAllPending('Reconectando ao servidor...');
    if (socket) {
      try {
        socket.close(1000, 'Reconexão');
      } catch {}
      socket = null;
    }

    connectionStatus = 'connecting';
    lastError = '';
    notify();

    // Carrega snapshot inicial via HTTP para exibição imediata
    try {
      const initial = await fetchJson('/v1/state');
      if (generation !== epoch) return;
      officialState = initial;
      connectionStatus = 'http-ready';
      notify({ type: 'initial-sync' });
    } catch (err) {
      if (generation !== epoch) return;
      connectionStatus = 'offline';
      lastError = err.message || 'Servidor oficial inacessível no momento.';
      notify();
      scheduleReconnect();
      return;
    }

    // Abre canal WebSocket em tempo real
    try {
      const wsUrl = getWebSocketUrl();
      const ws = new WebSocket(wsUrl);
      socket = ws;

      ws.addEventListener('open', () => {
        if (generation !== epoch) {
          ws.close();
          return;
        }
        reconnectAttempts = 0;
        connectionStatus = 'connected';
        lastError = '';
        notify();
      });

      ws.addEventListener('message', (ev) => {
        if (generation !== epoch) return;
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.v !== PROTOCOL_VERSION) return;

        if (msg.type === 'connected' || msg.type === 'state') {
          connectionStatus = 'connected';
          applyIncomingState(msg.state, msg.event || null);
          return;
        }

        if (msg.type === 'ack') {
          if (msg.state) {
            applyIncomingState(msg.state, msg.event || null);
          }
          const job = pendingCommands.get(msg.id);
          if (job) {
            pendingCommands.delete(msg.id);
            clearTimeout(job.timer);
            job.resolve(msg);
          }
          return;
        }

        if (msg.type === 'error') {
          if (msg.state) {
            applyIncomingState(msg.state);
          }
          const err = new Error(msg.message || 'Operação recusada pelo servidor.');
          err.code = msg.code || 'SERVER_ERROR';
          const job = msg.id ? pendingCommands.get(msg.id) : null;
          if (job) {
            pendingCommands.delete(msg.id);
            clearTimeout(job.timer);
            job.reject(err);
          } else {
            lastError = err.message;
            notify();
          }
        }
      });

      ws.addEventListener('close', () => {
        if (generation !== epoch) return;
        socket = null;
        rejectAllPending('Conexão em tempo real encerrada.');
        scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        if (generation !== epoch) return;
        // O evento close subsequente acionará a reconexão exponencial
      });
    } catch {
      connectionStatus = officialState ? 'http-ready' : 'offline';
      notify();
    }
  }

  async function verifyAdminPin(pin) {
    return fetchJson('/v1/admin/verify', {
      method: 'POST',
      adminPin: pin,
      body: {}
    });
  }

  async function sendCommand(
    type,
    data = {},
    { useOptimisticVersion = true, requiresAdmin = false, adminPin = null } = {}
  ) {
    const id = createUid();
    const expectedVersion = useOptimisticVersion && officialState ? officialState.version : null;
    const actorName = getEffectiveActorName(
      officialState?.participants || [],
      officialState?.drivers || []
    );

    const storedPin = getStoredAdminPin();
    const mustUseHttpWithPin =
      requiresAdmin ||
      ADMIN_PROTECTED_COMMANDS.has(type) ||
      Boolean(adminPin) ||
      (type === 'save-round-result' && Boolean(storedPin));

    // Comandos protegidos sempre trafegam por HTTP para envio seguro do cabeçalho X-Admin-Pin
    if (
      !mustUseHttpWithPin &&
      socket &&
      socket.readyState === WebSocket.OPEN &&
      connectionStatus === 'connected'
    ) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCommands.delete(id);
          reject(new Error('Tempo limite excedido aguardando confirmação do servidor.'));
        }, 10000);
        pendingCommands.set(id, { resolve, reject, timer });
        socket.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            id,
            type,
            expectedVersion,
            actorName,
            data
          })
        );
      });
    }

    const response = await fetchJson('/v1/command', {
      method: 'POST',
      adminPin,
      includeStoredAdminPin: true,
      body: {
        id,
        type,
        expectedVersion,
        actorName,
        data
      }
    });
    if (response?.state) {
      applyIncomingState(response.state, response.event || null);
    }
    return response;
  }

  async function prepareVisionUpload(payload) {
    const id = createUid();
    const actorName = getEffectiveActorName(
      officialState?.participants || [],
      officialState?.drivers || []
    );
    return fetchJson('/v1/vision/prepare', {
      method: 'POST',
      timeoutMs: 58000,
      body: {
        id,
        actorName,
        ...payload
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      reconnectAttempts = 0;
      connect();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && ['offline', 'reconnecting'].includes(connectionStatus)) {
        reconnectAttempts = 0;
        connect();
      }
    });
  }

  return {
    connect,
    verifyAdminPin,
    sendCommand,
    prepareVisionUpload,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get current() {
      return {
        state: officialState,
        status: connectionStatus,
        error: lastError,
        serverUrl: getServerBaseUrl()
      };
    }
  };
}
