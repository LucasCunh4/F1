// Integração oficial com a API REST do Gemini Vision (generateContent) em memória.
// Otimizado para baixa latência (thinkingBudget: 0 na família 2.5, timeout individual
// de 20s por modelo com orçamento total de 50s e descarte imediato das imagens em memória).

import { DRIVERS_2025, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import {
  normalizeCaptureScope,
  validateVisionUploadDescriptor,
  mergeVisionExtractions
} from '../../shared/vision-contract.mjs';
import { AppError } from './protocol.mjs';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
// Ordem exata sem gemini-flash-latest para não repetir o mesmo modelo
const FALLBACK_FLASH_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const PER_ATTEMPT_TIMEOUT_MS = 20000; // 20s por tentativa individual
const TOTAL_BUDGET_MS = 50000; // Orçamento total máximo de 50s somando fallbacks

// Schema estritamente compatível com a API REST v1beta do Gemini:
// Apenas type, properties, items, enum e required.
const VISION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    detected_session_type: {
      type: 'STRING',
      enum: ['RACE', 'QUALIFYING', 'UNKNOWN']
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
                qualifying_position: { type: 'INTEGER' },
                status: {
                  type: 'STRING',
                  enum: ['FINISHED', 'DNF', 'DSQ', 'DNS']
                },
                fastest_lap: { type: 'BOOLEAN' },
                confidence: { type: 'NUMBER' },
                notes: { type: 'STRING' }
              },
              required: [
                'position',
                'raw_driver_text',
                'status',
                'fastest_lap',
                'confidence'
              ]
            }
          }
        },
        required: ['image_index', 'is_readable', 'entries']
      }
    }
  },
  required: ['detected_session_type', 'images']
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

export function isGemini25Family(modelId) {
  return /^gemini-2\.5(?:-|$)/i.test(normalizeModelId(modelId));
}

export function buildGenerationConfigForModel(modelId) {
  const config = {
    temperature: 0.1,
    responseMimeType: 'application/json',
    responseSchema: VISION_RESPONSE_SCHEMA
  };
  // Desativa thinking SOMENTE em modelos da família 2.5 (modelos 2.0 rejeitam thinkingConfig com HTTP 400)
  if (isGemini25Family(modelId)) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }
  return config;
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

async function discoverActiveFlashModels(apiKey, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1500, timeoutMs));
  try {
    const res = await fetch(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      signal: ctrl.signal,
      headers: {
        'x-goog-api-key': apiKey
      }
    });
    if (!res.ok) return [];
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const excludedTokens = ['tts', 'audio', 'imagen', 'image-generation', 'embedding', 'veo', 'aqa', 'bisheng', 'thinking-exp', 'flash-latest'];

    return models
      .filter((m) => {
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        const id = normalizeModelId(m?.name).toLowerCase();
        if (!id.startsWith('gemini-') || !id.includes('flash')) return false;
        return !excludedTokens.some((tok) => id.includes(tok));
      })
      .map((m) => normalizeModelId(m.name))
      .slice(0, 3);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildPromptText({ captureScope, roundInfo, participants = [], imageCount }) {
  const normalizedScope = normalizeCaptureScope(captureScope);
  const sessionLabel =
    normalizedScope === 'QUALIFYING'
      ? 'QUALIFYING (grid de largada 1..20; fastest_lap sempre false)'
      : 'RACE (resultado final 1..20, status FINISHED/DNF/DSQ/DNS e fastest_lap)';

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
      return `- Se aparecer "${photoName}" na foto, mapeie OBRIGATORIAMENTE para driver_id="${driverId}" (equipe ${team}, substituindo ${official.name}).`;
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

  const roundTag = roundInfo
    ? `Etapa ${roundInfo.roundNumber}: ${roundInfo.circuitName || roundInfo.grandPrix || ''}.`
    : '';

  return [
    `Extraia a tabela de resultados do jogo F1 25 em JSON. Sessão: ${sessionLabel}. ${roundTag} Fotos: ${imageCount}.`,
    humanSection,
    'PILOTOS IA RESTANTES DO GRID 2025 (driver_id | Nome (Código #Número, Equipe)):',
    aiDriversRoster,
    'REGRAS:',
    '- Retorne em `images` cada foto separada (`image_index`: 1 ou 2).',
    '- Respeite primeiro os nomes exatos dos JOGADORES HUMANOS acima; para os demais, associe sobrenomes ou abreviações ao `driver_id` de IA correspondente. Se aparecer gamertag desconhecida, deduza pela equipe caso o companheiro já esteja na tabela (confidence ~0.78); se ilegível/ambíguo, use `driver_id: ""`, copie o texto em `raw_driver_text` e indique `team_hint`/`notes`.',
    '- `status`: "FINISHED" (tempo/+volta), "DNF" (DNF/RET/NC), "DSQ" (DSQ/DQ) ou "DNS".',
    '- `fastest_lap`: true apenas na linha com ícone/destaque roxo de melhor volta em RACE (sempre false em QUALIFYING).',
    '- `qualifying_position`: preencha 1..20 somente se houver coluna GRID visível em RACE; senão 0.',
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
  captureScope,
  roundInfo = null,
  participants = [],
  priorQualifying = {},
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
  const normalizedScope = normalizeCaptureScope(captureScope);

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
      roundId: roundInfo?.id || 'round-check',
      captureScope: normalizedScope,
      images
    },
    { requireImageData: true }
  );

  const promptText = buildPromptText({
    captureScope: normalizedScope,
    roundInfo,
    participants,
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
    if (fb !== 'gemini-flash-latest' && !candidateModels.includes(fb)) {
      candidateModels.push(fb);
    }
  }

  const startedAt = Date.now();
  const attemptedModels = [];
  const attemptDiagnostics = [];
  let dynamicDiscoveryDone = false;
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

      const attemptLimitMs = Math.min(perAttemptTimeoutMs, remainingBudget);
      const attemptController = new AbortController();
      const attemptTimer = setTimeout(() => attemptController.abort(), attemptLimitMs);

      const attemptPayload = {
        contents: [
          {
            role: 'user',
            parts
          }
        ],
        generationConfig: buildGenerationConfigForModel(currentModel)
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
            // Se a imagem foi bloqueada ou resposta vazia explícita de leitura, não precisa repetir se não houver outro modelo
            if (parseErr instanceof AppError && parseErr.code === 'VISION_UNREADABLE' && idx === candidateModels.length - 1) {
              throw new AppError(parseErr.code, parseErr.message, parseErr.status, {
                upstreamStatus: 200,
                model: currentModel,
                upstreamMessage: attemptDiagnostics.join(' | '),
                attemptedModels
              });
            }
            continue;
          }
        }

        const rawErrorText = await response.text();
        const shortUpstreamMsg = summarizeUpstreamErrorBody(rawErrorText);

        console.error('[GeminiVision] Erro HTTP na tentativa generateContent', {
          model: currentModel,
          upstreamStatus: response.status,
          thinkingDisabled: isGemini25Family(currentModel),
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

        if (isModelNotFound && !dynamicDiscoveryDone) {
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

        // Continua automaticamente para o próximo fallback (404, 429 por modelo, 500/503 ou 400 específico do modelo)
        continue;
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
          continue;
        }
        const netMsg = attemptErr?.message || 'falha fetch';
        console.error('[GeminiVision] Erro de rede na tentativa', {
          model: currentModel,
          error: netMsg
        });
        attemptDiagnostics.push(`${currentModel}: rede (${netMsg})`);
        continue;
      } finally {
        clearTimeout(attemptTimer);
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
  const priorQualMap = new Map(
    Object.entries(priorQualifying || {}).map(([driverId, qPos]) => [driverId, Number(qPos)])
  );

  const merged = mergeVisionExtractions(extractedImages, DRIVERS_2025, {
    participants,
    priorQualifyingByDriver: priorQualMap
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

  if (structured?.detected_session_type === 'QUALIFYING' && normalizedScope === 'RACE') {
    merged.warnings.unshift({
      type: 'SESSION_MISMATCH',
      severity: 'warning',
      message: 'A imagem parece ser de Classificação (Qualifying), mas você selecionou Corrida Principal. Confira antes de confirmar.'
    });
  } else if (structured?.detected_session_type === 'RACE' && normalizedScope === 'QUALIFYING') {
    merged.warnings.unshift({
      type: 'SESSION_MISMATCH',
      severity: 'warning',
      message: 'A imagem parece ser de Corrida Principal, mas você selecionou Classificação (Qualifying). Confira antes de confirmar.'
    });
  }

  return {
    status: 'EXTRACTED',
    model: usedModel,
    attemptedModels,
    captureScope: normalizedScope,
    detectedSessionType: structured?.detected_session_type || 'UNKNOWN',
    generalNotes: structured?.general_notes || '',
    imagesProcessed: images.length,
    imagesDiscardedImmediately: true,
    persistedInDatabase: false,
    extractedCount: merged.extractedCount,
    completeGrid: merged.completeGrid,
    requiresHumanReview: merged.requiresHumanReview || merged.warnings.length > 0,
    warnings: merged.warnings,
    rows: merged.rows,
    conferenceGrid: merged.conferenceGrid
  };
}
