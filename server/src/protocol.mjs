export const PROTOCOL_VERSION = 1;
export const MAX_WS_BYTES = 65536;
export const MAX_HTTP_BYTES = 22 * 1024 * 1024; // Suporta envio temporário de até 2 fotos em memória

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CHAMPIONSHIP_CODE_LENGTH = 6;

export const ERROR_MESSAGES = Object.freeze({
  BAD_PAYLOAD: 'Dados enviados são inválidos ou incompletos.',
  NOT_FOUND: 'Recurso solicitado não foi encontrado.',
  CODE_REQUIRED: 'Informe um código de campeonato válido (6 caracteres).',
  CHAMPIONSHIP_NOT_FOUND: 'Campeonato não encontrado para este código. Confira o código ou link.',
  ORIGIN_DENIED: 'Origem não autorizada para acessar o servidor do campeonato.',
  MESSAGE_TOO_LARGE: 'O tamanho da requisição excede o limite permitido.',
  STALE_STATE: 'O campeonato foi atualizado por outro participante. Sincronizando dados mais recentes.',
  REQUEST_REUSED: 'Este identificador de requisição já foi utilizado com dados diferentes.',
  DUPLICATE_DRIVER_ASSIGNMENT: 'Este piloto já está ocupado por outro jogador neste campeonato.',
  DRIVER_UNAVAILABLE: 'Este piloto está marcado como indisponível.',
  ROUND_LOCKED: 'Esta etapa já está sendo processada por outro envio simultâneo. Aguarde alguns segundos.',
  ROUND_HAS_RESULTS: 'Esta etapa já possui resultado oficial. Remova o resultado antes de excluir a pista.',
  DUPLICATE_DRIVER_IN_RACE: 'O mesmo piloto não pode aparecer duas vezes na mesma etapa.',
  DUPLICATE_FINISH_POSITION: 'Dois pilotos não podem ocupar a mesma posição final classificada.',
  DUPLICATE_QUALIFYING_POSITION: 'Dois pilotos não podem ocupar a mesma posição no grid de largada.',
  MULTIPLE_FASTEST_LAPS: 'Apenas um piloto pode registrar a volta mais rápida da corrida.',
  GEMINI_KEY_MISSING: 'A chave secreta GEMINI_API_KEY não está configurada no servidor Cloudflare Workers.',
  VISION_RATE_LIMIT: 'Limite temporário da API Gemini atingido. Aguarde alguns segundos e tente novamente.',
  VISION_AUTH_ERROR: 'Falha de autenticação com a API Gemini. Verifique a chave GEMINI_API_KEY no Cloudflare.',
  VISION_UNREADABLE: 'Não foi possível extrair posições válidas das imagens enviadas. Tente uma foto mais nítida.',
  VISION_UPSTREAM_ERROR: 'Serviço de leitura por IA temporariamente indisponível. Tente novamente ou preencha manualmente.',
  RATE_LIMIT: 'Muitas operações seguidas. Aguarde alguns instantes.',
  INTERNAL_ERROR: 'Não foi possível concluir a operação no servidor.'
});

export class AppError extends Error {
  constructor(code = 'BAD_PAYLOAD', customMessage = null, status = 400, details = null) {
    super(customMessage || ERROR_MESSAGES[code] || ERROR_MESSAGES.BAD_PAYLOAD);
    this.code = code;
    this.status = status;
    if (details && typeof details === 'object') {
      this.upstreamStatus = details.upstreamStatus ?? null;
      this.model = details.model ?? null;
      this.upstreamMessage = details.upstreamMessage ? String(details.upstreamMessage).slice(0, 320) : null;
      this.attemptedModels = Array.isArray(details.attemptedModels) ? details.attemptedModels : null;
    }
  }
}

export function requireValue(condition, code = 'BAD_PAYLOAD', status = 400, customMessage = null) {
  if (!condition) {
    throw new AppError(code, customMessage, status);
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateRequestId(id) {
  requireValue(typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(id), 'BAD_PAYLOAD', 400, 'requestId inválido.');
  return id;
}

export function sanitizeText(value, maxLength = 80, allowEmpty = false) {
  requireValue(typeof value === 'string', 'BAD_PAYLOAD');
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  requireValue(cleaned.length <= maxLength, 'BAD_PAYLOAD', 400, `Texto excede ${maxLength} caracteres.`);
  if (!allowEmpty) {
    requireValue(cleaned.length > 0, 'BAD_PAYLOAD', 400, 'Campo obrigatório em branco.');
  }
  return cleaned;
}

export function extractChampionshipCode(raw) {
  const input = String(raw || '').trim();
  if (!input) return '';
  let candidate = input;
  const urlMatch = input.match(/[?&]code=([A-Za-z0-9]+)/i);
  if (urlMatch) {
    candidate = urlMatch[1];
  } else {
    candidate = candidate.replace(/^#/, '').replace(/[^A-Za-z0-9]/g, '');
  }
  return candidate.toUpperCase();
}

export function normalizeChampionshipCode(raw) {
  const code = extractChampionshipCode(raw);
  requireValue(
    /^[A-Z0-9]{6}$/.test(code),
    'CODE_REQUIRED',
    400,
    'Informe um código de campeonato válido com 6 caracteres.'
  );
  return code;
}

export function generateChampionshipCode() {
  const bytes = new Uint8Array(CHAMPIONSHIP_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < CHAMPIONSHIP_CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function parseWsEnvelope(raw) {
  requireValue(typeof raw === 'string', 'MESSAGE_TOO_LARGE', 413);
  requireValue(new TextEncoder().encode(raw).length <= MAX_WS_BYTES, 'MESSAGE_TOO_LARGE', 413);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError('BAD_PAYLOAD');
  }
  requireValue(isPlainObject(parsed), 'BAD_PAYLOAD');
  requireValue(parsed.v === PROTOCOL_VERSION && typeof parsed.type === 'string', 'BAD_PAYLOAD');
  validateRequestId(parsed.id);
  requireValue(parsed.data === undefined || isPlainObject(parsed.data), 'BAD_PAYLOAD');
  return {
    v: PROTOCOL_VERSION,
    id: parsed.id,
    type: parsed.type,
    expectedVersion: Number.isSafeInteger(parsed.expectedVersion) ? parsed.expectedVersion : null,
    actorName: typeof parsed.actorName === 'string' ? parsed.actorName.slice(0, 60) : null,
    data: parsed.data || {}
  };
}

function scrubSecrets(text) {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/key=[^&\s]+/gi, 'key=[REDACTED]')
    .slice(0, 320);
}

export function formatError(error, id = null) {
  const isApp = error instanceof AppError;
  const code = isApp ? error.code : 'INTERNAL_ERROR';
  const message = isApp ? error.message : ERROR_MESSAGES.INTERNAL_ERROR;
  const payload = {
    v: PROTOCOL_VERSION,
    type: 'error',
    id,
    code,
    message
  };

  if (isApp) {
    if (error.upstreamStatus !== null && error.upstreamStatus !== undefined) {
      payload.upstreamStatus = error.upstreamStatus;
    }
    if (error.model) {
      payload.model = error.model;
    }
    if (error.upstreamMessage) {
      payload.upstreamMessage = scrubSecrets(error.upstreamMessage);
    }
    if (Array.isArray(error.attemptedModels) && error.attemptedModels.length > 0) {
      payload.attemptedModels = error.attemptedModels;
    }
  } else if (error?.message) {
    payload.upstreamMessage = scrubSecrets(error.message);
  }

  return payload;
}
