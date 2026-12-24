// Módulo de sincronização em tempo real (WebSocket + HTTP REST) isolado por código de campeonato.
// O banco SQLite no Durable Object é a única fonte oficial de verdade.

import {
  getApiBaseUrl,
  getWebSocketUrl,
  extractChampionshipCode,
  getEffectiveActorName
} from './config.mjs';

const PROTOCOL_VERSION = 1;

function createUid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createRealtimeClient() {
  let socket = null;
  let activeCode = '';
  let officialState = null;
  let connectionStatus = 'idle'; // 'idle' | 'connecting' | 'connected' | 'http-ready' | 'reconnecting' | 'offline' | 'not-found'
  let lastError = '';
  let epoch = 0;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  const pendingCommands = new Map();
  const listeners = new Set();

  function notify(event = null) {
    const snapshot = {
      code: activeCode,
      state: officialState,
      status: connectionStatus,
      error: lastError,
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
      nextState.code !== officialState.code ||
      nextState.version >= officialState.version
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

  async function fetchJson(path, { method = 'GET', body = null, timeoutMs = 12000 } = {}) {
    const base = getApiBaseUrl();
    const url = `${base}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method,
        cache: 'no-store',
        signal: controller.signal,
        headers: body !== null && body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== null && body !== undefined ? JSON.stringify(body) : undefined
      });
      const rawText = await response.text();
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        const parseErr = new Error('Resposta inesperada do servidor.');
        parseErr.code = 'NON_JSON_RESPONSE';
        parseErr.httpStatus = response.status;
        parseErr.upstreamMessage = rawText.replace(/\s+/g, ' ').slice(0, 200) || `HTTP ${response.status}`;
        throw parseErr;
      }
      if (!response.ok) {
        if (data?.state) {
          applyIncomingState(data.state);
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
        const timeoutErr = new Error('Tempo limite excedido aguardando o servidor.');
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      if (err?.code) throw err;
      throw new Error(err?.message || 'Sem conexão com o servidor.');
    } finally {
      clearTimeout(timeout);
    }
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (!activeCode) return;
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
      if (activeCode) connect(activeCode);
    }, delay);
  }

  function disconnect() {
    epoch += 1;
    clearTimeout(reconnectTimer);
    rejectAllPending('Desconectado do campeonato.');
    if (socket) {
      try {
        socket.close(1000, 'Troca de campeonato');
      } catch {}
      socket = null;
    }
    activeCode = '';
    officialState = null;
    connectionStatus = 'idle';
    lastError = '';
    reconnectAttempts = 0;
    notify({ type: 'disconnected' });
  }

  async function createChampionship({ name, season = 2025, circuitIds, creator, fastestLapPointEnabled = true }) {
    return fetchJson('/v1/championships', {
      method: 'POST',
      timeoutMs: 15000,
      body: { name, season, circuitIds, creator, fastestLapPointEnabled: fastestLapPointEnabled !== false }
    });
  }

  async function fetchChampionshipByCode(rawCode) {
    const code = extractChampionshipCode(rawCode);
    if (!code) {
      const err = new Error('Informe um código válido com 6 caracteres.');
      err.code = 'CODE_REQUIRED';
      throw err;
    }
    return fetchJson(`/v1/championships/${encodeURIComponent(code)}`);
  }

  async function connect(rawCode, { initialSnapshot = null } = {}) {
    const code = extractChampionshipCode(rawCode);
    if (!code) {
      disconnect();
      return false;
    }

    const generation = ++epoch;
    clearTimeout(reconnectTimer);
    rejectAllPending('Reconectando...');
    if (socket) {
      try {
        socket.close(1000, 'Reconexão');
      } catch {}
      socket = null;
    }

    activeCode = code;
    lastError = '';
    if (initialSnapshot && initialSnapshot.code === code) {
      officialState = initialSnapshot;
      connectionStatus = 'http-ready';
      notify({ type: 'initial-sync' });
    } else {
      officialState = null;
      connectionStatus = 'connecting';
      notify();
      try {
        const initial = await fetchJson(`/v1/state?code=${encodeURIComponent(code)}`);
        if (generation !== epoch) return false;
        officialState = initial;
        connectionStatus = 'http-ready';
        notify({ type: 'initial-sync' });
      } catch (err) {
        if (generation !== epoch) return false;
        if (err?.code === 'CHAMPIONSHIP_NOT_FOUND' || err?.httpStatus === 404) {
          connectionStatus = 'not-found';
          lastError = err.message || 'Campeonato não encontrado.';
          notify({ type: 'not-found' });
          return false;
        }
        connectionStatus = 'offline';
        lastError = err.message || 'Servidor indisponível.';
        notify();
        scheduleReconnect();
        return false;
      }
    }

    // Abre canal WebSocket em tempo real exclusivo deste campeonato
    try {
      const wsUrl = getWebSocketUrl(code);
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

        if (msg.type === 'deleted') {
          notify({ type: 'championship-deleted' });
          return;
        }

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
        // O evento close subsequente acionará a reconexão exponencial
      });
    } catch {
      connectionStatus = officialState ? 'http-ready' : 'offline';
      notify();
    }

    return true;
  }

  async function sendCommand(type, data = {}, { useOptimisticVersion = true, codeOverride = null } = {}) {
    const targetCode = extractChampionshipCode(codeOverride || activeCode);
    if (!targetCode) {
      throw new Error('Nenhum campeonato ativo selecionado.');
    }

    const id = createUid();
    const isCurrent = targetCode === activeCode;
    const expectedVersion = useOptimisticVersion && isCurrent && officialState ? officialState.version : null;
    const actorName = getEffectiveActorName(
      targetCode,
      officialState?.participants || [],
      officialState?.drivers || []
    );

    if (
      isCurrent &&
      socket &&
      socket.readyState === WebSocket.OPEN &&
      connectionStatus === 'connected'
    ) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCommands.delete(id);
          reject(new Error('Tempo limite excedido aguardando confirmação.'));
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

    const response = await fetchJson(`/v1/command?code=${encodeURIComponent(targetCode)}`, {
      method: 'POST',
      body: {
        id,
        code: targetCode,
        type,
        expectedVersion,
        actorName,
        data
      }
    });
    if (isCurrent && response?.state) {
      applyIncomingState(response.state, response.event || null);
    }
    return response;
  }

  async function prepareVisionUpload(payload) {
    if (!activeCode) {
      throw new Error('Nenhum campeonato ativo selecionado.');
    }
    const id = createUid();
    const actorName = getEffectiveActorName(
      activeCode,
      officialState?.participants || [],
      officialState?.drivers || []
    );
    return fetchJson(`/v1/vision/prepare?code=${encodeURIComponent(activeCode)}`, {
      method: 'POST',
      timeoutMs: 58000,
      body: {
        id,
        code: activeCode,
        actorName,
        ...payload
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => {
      if (activeCode) {
        reconnectAttempts = 0;
        connect(activeCode);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && activeCode && ['offline', 'reconnecting'].includes(connectionStatus)) {
        reconnectAttempts = 0;
        connect(activeCode);
      }
    });
  }

  return {
    createChampionship,
    fetchChampionshipByCode,
    connect,
    disconnect,
    sendCommand,
    prepareVisionUpload,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get current() {
      return {
        code: activeCode,
        state: officialState,
        status: connectionStatus,
        error: lastError
      };
    }
  };
}
