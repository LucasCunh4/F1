// Integração oficial com a API REST do Gemini Vision (generateContent) em memória.
// Otimizado para baixa latência (timeout individual de 20s por modelo, orçamento total
// de 50s, retry automático sem thinkingConfig em HTTP 400, descoberta automática de
// modelos flash com cache em memória em caso de 404 e descarte imediato das imagens).

import { DRIVERS_2025, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import {
  normalizeCaptureScope,
  validateVisionUploadDescriptor,
  mergeVisionExtractions,
  resolveDetectedRound
} from '../../shared/vision-contract.mjs';
import { AppError } from './protocol.mjs';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const FALLBACK_FLASH_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-latest',
  'gemini-flash-lite-latest'
];

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const PER_ATTEMPT_TIMEOUT_MS = 20000; // 20s por tentativa individual
const TOTAL_BUDGET_MS = 50000; // Orçamento total máximo de 50s somando fallbacks
const DISCOVERY_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutos em memória no Worker

// Cache leve em memória no isolate do Worker (evita consultas repetidas a /v1beta/models)
const discoveredModelsCache = {
  models: [],
  expiresAt: 0
};

// Memoriza modelos que rejeitam thinkingBudget: 0 com HTTP 400 para evitar retry extra
const modelsRejectingThinkingBudgetZero = new Set();

export function clearGeminiVisionRuntimeCaches() {
  discoveredModelsCache.models = [];
  discoveredModelsCache.expiresAt = 0;
  modelsRejectingThinkingBudgetZero.clear();
}

// Schema estritamente compatível com a API REST v1beta do Gemini:
// Apenas type, properties, items, enum e required.
const VISION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    detected_session_type: {
      type: 'STRING',
      enum: ['RACE', 'UNKNOWN']
    },
    detected_round_id: {
      type: 'STRING'
    },
    detected_track_name: {
      type: 'STRING'
    },
    fastest_lap_driver_id: {
      type: 'STRING'
    },
    fastest_lap_time: {
      type: 'STRING'
    },
    general_notes: {
      type: 'STRING'
    },
    images: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          image_index: { type: 'INTEGER' },
          is_readable: { type: 'BOOLEAN' },
          image_notes: { type: 'STRING' },
          entries: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                position: { type: 'INTEGER' },
                driver_id: { type: 'STRING' },
                raw_driver_text: { type: 'STRING' },
                team_hint: { type: 'STRING' },
                status: {
                  type: 'STRING',
                  enum: ['FINISHED', 'DNF', 'DSQ', 'DNS']
                },
                fastest_lap: { type: 'BOOLEAN' },
                best_lap_time: { type: 'STRING' },
                confidence: { type: 'NUMBER' },
                notes: { type: 'STRING' }
              },
              required: [
                'position',
                'raw_driver_text',
                'status',
                'fastest_lap',
                'best_lap_time',
                'confidence'
              ]
            }
          }
        },
        required: ['image_index', 'is_readable', 'entries']
      }
    }
  },
  required: [
    'detected_session_type',
    'detected_round_id',
    'detected_track_name',
    'fastest_lap_driver_id',
    'fastest_lap_time',
    'images'
  ]
};

export function sanitizePureBase64(raw) {
  let str = String(raw || '').trim();
  if (!str) return '';
  const commaIdx = str.indexOf(',');
  if (/^data:/i.test(str) && commaIdx >= 0) {
    str = str.slice(commaIdx + 1);
  }
  str = str.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const mod = str.length % 4;
  if (mod === 2) str += '==';
  else if (mod === 3) str += '=';
  return str;
}

function sanitizeApiKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

function normalizeModelId(rawModel) {
  return String(rawModel || '')
    .trim()
    .replace(/^models\//i, '')
    .trim();
}

export function shouldAttemptZeroThinkingBudget(modelId) {
  const normalized = normalizeModelId(modelId).toLowerCase();
  if (!normalized || modelsRejectingThinkingBudgetZero.has(normalized)) {
    return false;
  }
  // Modelos 2.5+, 3.x+ e aliases flash-latest podem ativar thinking por padrão;
  // se algum modelo rejeitar thinkingBudget: 0 com HTTP 400, fazemos retry automático sem thinkingConfig.
  if (/^gemini-(?:2\.5|[3-9](?:\.\d+)?)(?:-|$)/i.test(normalized)) {
    return true;
  }
  return normalized === 'gemini-flash-latest' || normalized === 'gemini-flash-lite-latest';
}

export function buildGenerationConfigForModel(modelId, { disableThinking = true } = {}) {
  const config = {
    temperature: 0.1,
    responseMimeType: 'application/json',
    responseSchema: VISION_RESPONSE_SCHEMA
  };
  if (disableThinking && shouldAttemptZeroThinkingBudget(modelId)) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }
  return config;
}

function isThinkingConfigRejection(httpStatus, upstreamMsg) {
  if (httpStatus !== 400) return false;
  return /thinking|thinking_?budget|thinking_?config|thinking_?level|budget\s*0/i.test(
    String(upstreamMsg || '')
  );
}

function summarizeUpstreamErrorBody(rawBodyText) {
  const raw = String(rawBodyText || '').trim();
  if (!raw) return 'sem corpo de erro';
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error;
    if (err && typeof err === 'object') {
      const statusTag = err.status ? `[${err.status}] ` : '';
      const msg = err.message || JSON.stringify(err);
      return `${statusTag}${msg}`.slice(0, 180);
    }
  } catch {}
  return raw.replace(/\s+/g, ' ').slice(0, 160);
}

function scoreDiscoveredFlashModel(modelId) {
  const id = normalizeModelId(modelId).toLowerCase();
  const verMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
  const major = verMatch ? Number(verMatch[1]) : 0;
  const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
  const versionScore = major * 100 + minor * 10;
  const isLite = id.includes('flash-lite') ? 4 : 0;
  const isStable = !/(preview|exp|experimental|001|002)/.test(id) ? 3 : 0;
  const isAliasLatest = id.endsWith('-latest') ? 1 : 0;
  return versionScore * 10 + isLite + isStable + isAliasLatest;
}

async function discoverActiveFlashModels(apiKey, timeoutMs = 5000) {
  const now = Date.now();
  if (discoveredModelsCache.models.length > 0 && now < discoveredModelsCache.expiresAt) {
    return [...discoveredModelsCache.models];
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1500, timeoutMs));
  try {
    const res = await fetch(
      `${GEMINI_API_BASE}?key=${encodeURIComponent(apiKey)}&pageSize=100`,
      {
        method: 'GET',
        signal: ctrl.signal
      }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const excludedTokens = [
      'tts',
      'audio',
      'imagen',
      'image-generation',
      'embedding',
      'veo',
      'aqa',
      'bisheng',
      'live',
      'robotics',
      'computer-use',
      'customtools'
    ];

    const filtered = models
      .filter((m) => {
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        const id = normalizeModelId(m?.name).toLowerCase();
        if (!id.startsWith('gemini-') || !id.includes('flash')) return false;
        return !excludedTokens.some((tok) => id.includes(tok));
      })
      .map((m) => normalizeModelId(m.name))
      .sort((a, b) => scoreDiscoveredFlashModel(b) - scoreDiscoveredFlashModel(a))
      .slice(0, 5);

    if (filtered.length > 0) {
      discoveredModelsCache.models = filtered;
      discoveredModelsCache.expiresAt = Date.now() + DISCOVERY_CACHE_TTL_MS;
    }

    return filtered;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildPromptText({
  rounds = [],
  roundInfo = null,
  participants = [],
  imageCount
}) {
  const driversById = new Map(DRIVERS_2025.map((d) => [d.id, d]));
  const humanDriverIds = new Set();

  const humanMappings = (Array.isArray(participants) ? participants : [])
    .map((p) => {
      const driverId = p?.driverId || p?.driver_id;
      const photoName = String(p?.photoName || p?.photo_name || p?.name || '').trim();
      const official = driversById.get(driverId);
      if (!driverId || !photoName || !official) return null;
      humanDriverIds.add(driverId);
      const team = TEAMS_BY_ID[official.teamId]?.name || official.teamId;
      return `- Se aparecer "${photoName}" na foto, mapeie OBRIGATORIAMENTE para driver_id="${driverId}" (equipe ${team}; vaga exclusiva deste jogador humano — o piloto oficial original não corre nesta vaga).`;
    })
    .filter(Boolean);

  const aiDriversRoster = DRIVERS_2025
    .filter((d) => !humanDriverIds.has(d.id))
    .map((d) => {
      const team = TEAMS_BY_ID[d.teamId]?.name || d.teamId;
      return `${d.id} | ${d.name} (${d.code} #${d.carNumber}, ${team})`;
    })
    .join('\n');

  const humanSection = humanMappings.length > 0
    ? ['JOGADORES HUMANOS NESTE CAMPEONATO (PRIORIDADE MÁXIMA):', ...humanMappings].join('\n')
    : '';

  const calendarList = (Array.isArray(rounds) && rounds.length > 0
    ? rounds
    : (roundInfo ? [roundInfo] : [])
  ).map((r) => {
    const label = r.shortName || r.circuitName || r.grandPrix || r.id;
    const aliasList = Array.isArray(r.aliases) && r.aliases.length > 0
      ? ` [${r.aliases.slice(0, 5).join(', ')}]`
      : '';
    const modeTag = r.isInverted ? 'INVERTIDA/REVERSE' : 'NORMAL';
    const statusTag = r.isOpen === false || r.status === 'COMPLETED' ? 'CONCLUÍDA' : 'ABERTA';
    return `- ${r.id} | Etapa ${r.roundNumber} | ${label}${aliasList} | ${modeTag} | ${statusTag}`;
  });

  const calendarSection = calendarList.length > 0
    ? [
        'ETAPAS DO CALENDÁRIO DESTE CAMPEONATO (round_id | Etapa | Pista [equivalentes PT/EN] | Sentido | Status):',
        ...calendarList
      ].join('\n')
    : '';

  return [
    `Extraia o resultado de CORRIDA (RACE) do jogo F1 25 em JSON. Fotos: ${imageCount}.`,
    calendarSection,
    humanSection,
    'PILOTOS IA RESTANTES DO GRID 2025 (driver_id | Nome (Código #Número, Equipe)):',
    aiDriversRoster,
    'REGRAS:',
    '- LEITURA DA PISTA: Leia o nome da pista/Grande Prêmio no CANTO SUPERIOR ESQUERDO da tela de resultados do F1 25 (pode estar em português ou inglês, e pode indicar "Invertida" / "Invertido" / "Reverse").',
    '- Copie o texto bruto lido no canto superior esquerdo em `detected_track_name` (ou "" se não aparecer).',
    '- Preencha `detected_round_id` com o `round_id` exato da lista de ETAPAS acima que corresponde à pista e ao sentido (normal vs invertida/reverse). Se houver mais de uma etapa na mesma pista, prefira a marcada como ABERTA. Se não conseguir identificar com segurança, retorne `detected_round_id: ""`.',
    '- `detected_session_type`: "RACE" (ou "UNKNOWN" se a foto não for de resultados).',
    '- Retorne em `images` cada foto separada (`image_index`: 1 ou 2), incluindo SOMENTE as linhas realmente visíveis na(s) imagem(ns) (NUNCA invente pilotos fora da captura).',
    '- Respeite primeiro os nomes exatos dos JOGADORES HUMANOS acima; para os demais, associe sobrenomes ou abreviações ao `driver_id` de IA correspondente. Se aparecer gamertag desconhecida, deduza pela equipe caso o companheiro já esteja na tabela (confidence ~0.78); se ilegível/ambíguo, use `driver_id: ""`, copie o texto em `raw_driver_text` e indique `team_hint`/`notes`.',
    '- `status`: "FINISHED" (tempo/+volta), "DNF" (DNF/RET/NC), "DSQ" (DSQ/DQ) ou "DNS".',
    '- VOLTA MAIS RÁPIDA OFICIAL DA CORRIDA: Identifique o piloto com ícone/destaque roxo ou painel de Melhor Volta / Fastest Lap e o TEMPO EXATO dessa volta (formato ex.: "1:18.432"). Marque `fastest_lap: true` na linha correspondente, preencha `fastest_lap_driver_id` com o `driver_id` e `fastest_lap_time` com o tempo exato. Se não estiver visível/legível, retorne "" (NUNCA invente um tempo).',
    '- MELHOR VOLTA PESSOAL (`best_lap_time`) EXCLUSIVA PARA JOGADORES HUMANOS: Para TODOS os JOGADORES HUMANOS visíveis nas imagens, leia o tempo na coluna "Melhor Volta" / "Best Lap" da linha dele (ex.: "1:18.432") e coloque em `best_lap_time` (ou "" se ilegível/cortado — NUNCA invente). Para TODOS os bots (pilotos de IA), retorne SEMPRE `best_lap_time: ""`.',
    '- Se ilegível, `is_readable: false` e motivo curto em `image_notes`.'
  ].filter(Boolean).join('\n');
}

function extractStructuredGeminiResponse(responseJson, model) {
  const blockReason = responseJson?.promptFeedback?.blockReason;
  if (blockReason) {
    throw new AppError(
      'VISION_UNREADABLE',
      `A imagem foi bloqueada pelo filtro da API Gemini (${blockReason}).`,
      422,
      { upstreamStatus: 200, model, upstreamMessage: `blockReason=${blockReason}` }
    );
  }

  const candidate = responseJson?.candidates?.[0];
  const finishReason = candidate?.finishReason || 'UNKNOWN';
  const rawParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const outputParts = rawParts.filter((p) => p && p.thought !== true && typeof p.text === 'string');
  const joinedText = (outputParts.length > 0 ? outputParts : rawParts)
    .map((p) => p?.text || '')
    .join('')
    .trim();

  const cleaned = joinedText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    throw new AppError(
      'VISION_UNREADABLE',
      'A IA retornou resposta vazia para as imagens enviadas.',
      422,
      { upstreamStatus: 200, model, upstreamMessage: `resposta vazia (finishReason=${finishReason})` }
    );
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {}
    }
    const snippet = cleaned.replace(/\s+/g, ' ').slice(0, 160);
    throw new AppError(
      'VISION_UPSTREAM_ERROR',
      'Não foi possível interpretar o JSON estruturado retornado pela IA.',
      502,
      {
        upstreamStatus: 200,
        model,
        upstreamMessage: `parse JSON falhou (${finishReason}): ${snippet}`
      }
    );
  }
}

export async function processResultImagesWithGemini({
  env,
  captureScope = 'RACE',
  roundInfo = null,
  rounds = [],
  participants = [],
  fastestLapPointEnabled = true,
  images = [],
  perAttemptTimeoutMs = PER_ATTEMPT_TIMEOUT_MS,
  totalBudgetMs = TOTAL_BUDGET_MS
}) {
  const apiKey = sanitizeApiKey(env?.GEMINI_API_KEY);
  if (!apiKey) {
    throw new AppError(
      'GEMINI_KEY_MISSING',
      'A variável secreta GEMINI_API_KEY não está configurada no servidor Cloudflare Workers.',
      503
    );
  }

  const configuredModel = normalizeModelId(env?.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL;
  const normalizedScope = normalizeCaptureScope(captureScope || 'RACE');

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    if (img && typeof img === 'object') {
      img.base64Data = sanitizePureBase64(img.base64Data);
      if (!img.base64Data || !/^[A-Za-z0-9+/]+=*$/.test(img.base64Data)) {
        throw new AppError(
          'BAD_PAYLOAD',
          `A codificação Base64 da imagem ${i + 1} é inválida.`,
          400
        );
      }
      img.sizeBytes = Math.ceil((img.base64Data.length * 3) / 4);
    }
  }

  validateVisionUploadDescriptor(
    {
      roundId: roundInfo?.id || null,
      captureScope: normalizedScope,
      images
    },
    { requireImageData: true }
  );

  const calendarRounds = Array.isArray(rounds) && rounds.length > 0
    ? rounds
    : (roundInfo ? [roundInfo] : []);

  const promptText = buildPromptText({
    rounds: calendarRounds,
    roundInfo,
    participants,
    fastestLapPointEnabled: fastestLapPointEnabled !== false,
    imageCount: images.length
  });

  const parts = [{ text: promptText }];
  images.forEach((img, idx) => {
    parts.push({ text: `IMAGEM ${idx + 1}:` });
    parts.push({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: img.base64Data
      }
    });
  });

  const candidateModels = [configuredModel];
  for (const fb of FALLBACK_FLASH_MODELS) {
    if (!candidateModels.includes(fb)) {
      candidateModels.push(fb);
    }
  }

  const startedAt = Date.now();
  const attemptedModels = [];
  const attemptDiagnostics = [];
  let dynamicDiscoveryDone = false;
  let sawModelNotFound = false;
  let structured = null;
  let usedModel = configuredModel;
  let lastHttpStatus = null;

  try {
    for (let idx = 0; idx < candidateModels.length; idx += 1) {
      const elapsed = Date.now() - startedAt;
      const remainingBudget = totalBudgetMs - elapsed;
      if (remainingBudget < 2500) {
        attemptDiagnostics.push(`orçamento total (${Math.round(totalBudgetMs / 1000)}s) esgotado`);
        break;
      }

      const currentModel = candidateModels[idx];
      attemptedModels.push(currentModel);
      usedModel = currentModel;

      let disableThinking = shouldAttemptZeroThinkingBudget(currentModel);
      let retriedWithoutThinking = false;

      while (true) {
        const currentRemainingBudget = totalBudgetMs - (Date.now() - startedAt);
        if (currentRemainingBudget < 2500) {
          attemptDiagnostics.push(`orçamento total (${Math.round(totalBudgetMs / 1000)}s) esgotado`);
          break;
        }

        const attemptLimitMs = Math.min(perAttemptTimeoutMs, currentRemainingBudget);
        const attemptController = new AbortController();
        const attemptTimer = setTimeout(() => attemptController.abort(), attemptLimitMs);
        const generationConfig = buildGenerationConfigForModel(currentModel, { disableThinking });
        const sentThinkingConfig = Boolean(generationConfig.thinkingConfig);

        const attemptPayload = {
          contents: [
            {
              role: 'user',
              parts
            }
          ],
          generationConfig
        };

        try {
          const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(currentModel)}:generateContent`;
          const response = await fetch(endpoint, {
            method: 'POST',
            signal: attemptController.signal,
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey
            },
            body: JSON.stringify(attemptPayload)
          });

          lastHttpStatus = response.status;

          if (response.ok) {
            const responseJson = await response.json();
            try {
              structured = extractStructuredGeminiResponse(responseJson, currentModel);
              break;
            } catch (parseErr) {
              const parseReason = parseErr?.upstreamMessage || parseErr?.message || 'falha parse JSON';
              console.error('[GeminiVision] Falha ao extrair JSON estruturado do modelo', {
                model: currentModel,
                reason: parseReason
              });
              attemptDiagnostics.push(`${currentModel}: ${parseReason}`);
              if (parseErr instanceof AppError && parseErr.code === 'VISION_UNREADABLE' && idx === candidateModels.length - 1) {
                throw new AppError(parseErr.code, parseErr.message, parseErr.status, {
                  upstreamStatus: 200,
                  model: currentModel,
                  upstreamMessage: attemptDiagnostics.join(' | '),
                  attemptedModels
                });
              }
              break;
            }
          }

          const rawErrorText = await response.text();
          const shortUpstreamMsg = summarizeUpstreamErrorBody(rawErrorText);

          // Compatibilidade com modelos 3.x+: se HTTP 400 rejeitar thinkingBudget/thinkingConfig,
          // repete imediatamente no mesmo modelo sem thinkingConfig antes de passar para fallback.
          if (sentThinkingConfig && !retriedWithoutThinking && isThinkingConfigRejection(response.status, shortUpstreamMsg)) {
            modelsRejectingThinkingBudgetZero.add(normalizeModelId(currentModel).toLowerCase());
            disableThinking = false;
            retriedWithoutThinking = true;
            console.warn('[GeminiVision] Modelo rejeitou thinkingConfig com HTTP 400; repetindo sem thinkingConfig', {
              model: currentModel,
              upstreamMessage: shortUpstreamMsg
            });
            continue;
          }

          console.error('[GeminiVision] Erro HTTP na tentativa generateContent', {
            model: currentModel,
            upstreamStatus: response.status,
            thinkingDisabled: sentThinkingConfig,
            upstreamMessage: shortUpstreamMsg
          });

          attemptDiagnostics.push(`${currentModel}: HTTP ${response.status} ${shortUpstreamMsg}`);

          // Erros de autenticação/chave inválida são fatais para todos os modelos — interrompe imediatamente
          if (response.status === 401 || response.status === 403) {
            throw new AppError(
              'VISION_AUTH_ERROR',
              'A API Gemini recusou a chave ou permissão do projeto (verifique GEMINI_API_KEY e restrições da chave).',
              502,
              {
                upstreamStatus: response.status,
                model: currentModel,
                upstreamMessage: attemptDiagnostics.join(' | '),
                attemptedModels
              }
            );
          }

          const isModelNotFound =
            response.status === 404 ||
            (response.status === 400 && /not found|not supported for generateContent|model.*does not exist/i.test(shortUpstreamMsg));

          if (isModelNotFound) {
            sawModelNotFound = true;
          }

          break;
        } catch (attemptErr) {
          if (attemptErr instanceof AppError) {
            throw attemptErr;
          }
          if (attemptErr?.name === 'AbortError') {
            const secs = Math.round(attemptLimitMs / 1000);
            console.error('[GeminiVision] Timeout individual no modelo, avançando para fallback', {
              model: currentModel,
              timeoutSeconds: secs
            });
            lastHttpStatus = 504;
            attemptDiagnostics.push(`${currentModel}: timeout ${secs}s`);
            break;
          }
          const netMsg = attemptErr?.message || 'falha fetch';
          console.error('[GeminiVision] Erro de rede na tentativa', {
            model: currentModel,
            error: netMsg
          });
          attemptDiagnostics.push(`${currentModel}: rede (${netMsg})`);
          break;
        } finally {
          clearTimeout(attemptTimer);
        }
      }

      if (structured) {
        break;
      }

      // Se esgotou a lista fixa após 404, descobre modelos flash ativos automaticamente (com cache em memória)
      if (sawModelNotFound && !dynamicDiscoveryDone && idx === candidateModels.length - 1) {
        dynamicDiscoveryDone = true;
        const leftForDiscovery = Math.min(5000, totalBudgetMs - (Date.now() - startedAt));
        if (leftForDiscovery > 1500) {
          const discovered = await discoverActiveFlashModels(apiKey, leftForDiscovery);
          for (const dm of discovered) {
            if (!candidateModels.includes(dm)) {
              candidateModels.push(dm);
            }
          }
        }
      }
    }

    if (!structured) {
      const combinedReasons = attemptDiagnostics.join(' | ') || 'Nenhuma tentativa obteve resposta válida.';
      const allTimedOut = attemptDiagnostics.length > 0 && attemptDiagnostics.every((d) => d.includes('timeout'));
      const anyRateLimited = lastHttpStatus === 429;

      if (anyRateLimited) {
        throw new AppError(
          'VISION_RATE_LIMIT',
          'Limite temporário de requisições da API Gemini atingido nos modelos consultados. Aguarde alguns segundos e tente novamente.',
          429,
          {
            upstreamStatus: 429,
            model: usedModel,
            upstreamMessage: combinedReasons,
            attemptedModels
          }
        );
      }

      if (allTimedOut) {
        throw new AppError(
          'VISION_UPSTREAM_ERROR',
          'Os modelos Gemini excederam o tempo limite de resposta. Tente enviar 1 foto por vez ou recortar apenas a tabela.',
          504,
          {
            upstreamStatus: 504,
            model: usedModel,
            upstreamMessage: combinedReasons,
            attemptedModels
          }
        );
      }

      throw new AppError(
        lastHttpStatus === 400 ? 'VISION_UNREADABLE' : 'VISION_UPSTREAM_ERROR',
        lastHttpStatus === 400
          ? 'A API Gemini rejeitou o formato da requisição ou da imagem enviada.'
          : 'Não foi possível concluir a leitura nos modelos Gemini disponíveis. Confira o detalhe técnico abaixo.',
        lastHttpStatus === 400 ? 400 : 502,
        {
          upstreamStatus: lastHttpStatus || 502,
          model: usedModel,
          upstreamMessage: combinedReasons,
          attemptedModels
        }
      );
    }
  } finally {
    for (const part of parts) {
      if (part.inlineData) {
        part.inlineData.data = '';
      }
    }
    for (const img of images) {
      if (img && typeof img === 'object') {
        img.base64Data = '';
      }
    }
  }

  const extractedImages = Array.isArray(structured?.images) ? structured.images : [];
  const merged = mergeVisionExtractions(extractedImages, DRIVERS_2025, {
    participants,
    fastestLapPointEnabled: fastestLapPointEnabled !== false,
    detectedFastestLapDriverId: structured?.fastest_lap_driver_id || '',
    detectedFastestLapTime: structured?.fastest_lap_time || '',
    checkFastestLapWarnings: true
  });

  const totalEntriesFound = extractedImages.reduce(
    (acc, img) => acc + (Array.isArray(img?.entries) ? img.entries.length : 0),
    0
  );

  if (totalEntriesFound === 0) {
    const imgNotes = extractedImages
      .map((img) => img?.image_notes)
      .filter(Boolean)
      .join(' ');
    console.error('[GeminiVision] Resposta sem entradas de pilotos', {
      model: usedModel,
      imgNotes
    });
    throw new AppError(
      'VISION_UNREADABLE',
      imgNotes
        ? `Nenhuma linha de resultado foi encontrada (${imgNotes}). Envie uma foto nítida da tabela do F1 25.`
        : 'Nenhuma posição de piloto foi identificada nas imagens enviadas. Verifique se a tabela de resultados do F1 25 está visível.',
      422,
      {
        upstreamStatus: 200,
        model: usedModel,
        upstreamMessage: [
          ...attemptDiagnostics,
          `${usedModel}: entries=[] ${imgNotes}`.trim()
        ].join(' | '),
        attemptedModels
      }
    );
  }

  const resolvedTrack = resolveDetectedRound({
    detectedRoundId: structured?.detected_round_id || '',
    detectedTrackName: structured?.detected_track_name || '',
    rounds: calendarRounds
  });

  return {
    status: 'EXTRACTED',
    model: usedModel,
    attemptedModels,
    captureScope: 'RACE',
    detectedSessionType: structured?.detected_session_type || 'RACE',
    detectedRoundId: resolvedTrack.detectedRoundId,
    detectedTrackName: resolvedTrack.detectedTrackName,
    fastestLapDriverId: merged.fastestLapDriverId,
    fastestLapTime: merged.fastestLapTime,
    autoFilledCount: merged.autoFilledCount,
    generalNotes: structured?.general_notes || '',
    imagesProcessed: images.length,
    imagesDiscardedImmediately: true,
    persistedInDatabase: false,
    extractedCount: merged.extractedCount,
    completeGrid: merged.completeGrid,
    requiresHumanReview: merged.requiresHumanReview,
    warnings: merged.warnings,
    rows: merged.rows,
    conferenceGrid: merged.conferenceGrid
  };
}
