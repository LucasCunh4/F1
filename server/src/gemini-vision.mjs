// Integração oficial com a API REST do Gemini Vision (generateContent) em memória.
// As imagens recebidas nunca são gravadas em SQLite, KV, R2 ou disco e têm suas
// referências descartadas imediatamente ao término do processamento.

import { DRIVERS_2025, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import {
  normalizeCaptureScope,
  validateVisionUploadDescriptor,
  mergeVisionExtractions
} from '../../shared/vision-contract.mjs';
import { AppError } from './protocol.mjs';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const FALLBACK_FLASH_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_TIMEOUT_MS = 40000;

// Schema estritamente compatível com a API REST v1beta do Gemini:
// Apenas type, properties, items, enum e required (sem nullable, $schema, default ou additionalProperties).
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
  // Remove todos os espaços, quebras de linha (\r, \n) e converte Base64 URL-safe se houver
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

function summarizeUpstreamErrorBody(rawBodyText) {
  const raw = String(rawBodyText || '').trim();
  if (!raw) return 'Sem corpo de erro retornado pelo Gemini.';
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error;
    if (err && typeof err === 'object') {
      const statusTag = err.status ? `[${err.status}] ` : '';
      const msg = err.message || JSON.stringify(err);
      return `${statusTag}${msg}`.slice(0, 300);
    }
  } catch {
    // Corpo não-JSON (ex.: HTML 502/404 de proxy Google)
  }
  return raw.replace(/\s+/g, ' ').slice(0, 260);
}

async function discoverActiveFlashModels(apiKey, signal) {
  try {
    const res = await fetch(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      signal,
      headers: {
        'x-goog-api-key': apiKey
      }
    });
    if (!res.ok) {
      console.error('[GeminiVision] Falha ao consultar lista dinâmica /v1beta/models', {
        status: res.status
      });
      return [];
    }
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const excludedTokens = ['tts', 'audio', 'imagen', 'image-generation', 'embedding', 'veo', 'aqa', 'bisheng', 'thinking-exp'];

    const flashCandidates = models
      .filter((m) => {
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        const id = normalizeModelId(m?.name).toLowerCase();
        if (!id.startsWith('gemini-') || !id.includes('flash')) return false;
        return !excludedTokens.some((tok) => id.includes(tok));
      })
      .map((m) => normalizeModelId(m.name));

    // Prioriza modelos estáveis (sem -exp) e versões mais recentes
    flashCandidates.sort((a, b) => {
      const aExp = a.includes('exp') ? 1 : 0;
      const bExp = b.includes('exp') ? 1 : 0;
      if (aExp !== bExp) return aExp - bExp;
      const aLite = a.includes('lite') ? 1 : 0;
      const bLite = b.includes('lite') ? 1 : 0;
      if (aLite !== bLite) return aLite - bLite;
      return b.localeCompare(a);
    });

    return flashCandidates.slice(0, 4);
  } catch (err) {
    console.error('[GeminiVision] Erro de rede ao descobrir modelos ativos', {
      error: err?.message || String(err)
    });
    return [];
  }
}

function buildPromptText({ captureScope, roundInfo, participants = [], imageCount }) {
  const normalizedScope = normalizeCaptureScope(captureScope);
  const sessionLabel =
    normalizedScope === 'QUALIFYING'
      ? 'CLASSIFICAÇÃO (QUALIFYING — GRID DE LARGADA, SEM VOLTA MAIS RÁPIDA DE CORRIDA)'
      : 'CORRIDA PRINCIPAL (RESULTADO FINAL, STATUS DE CHEGADA E VOLTA MAIS RÁPIDA)';

  const rosterLines = DRIVERS_2025.map((d) => {
    const team = TEAMS_BY_ID[d.teamId];
    const surname = d.name.split(' ').slice(-1)[0];
    return `- driver_id: "${d.id}" | nome: "${d.name}" | sobrenome: "${surname}" | código: "${d.code}" | número: #${d.carNumber} | equipe: "${team?.name || d.teamId}"`;
  }).join('\n');

  const participantsBlock = participants.length > 0
    ? `\nPARTICIPANTES HUMANOS VINCULADOS NESTE CAMPEONATO (caso apareça gamertag/ID online do jogador na linha do piloto):\n` +
      participants.map((p) => {
        const driver = DRIVERS_2025.find((d) => d.id === p.driverId);
        const team = driver ? TEAMS_BY_ID[driver.teamId] : null;
        return `- Jogador "${p.name}" controla driver_id: "${p.driverId}" (${driver?.name || p.driverId} — ${team?.name || ''})`;
      }).join('\n')
    : '';

  const roundContext = roundInfo
    ? `Etapa selecionada: Etapa ${roundInfo.roundNumber} — ${roundInfo.grandPrix || roundInfo.circuitName || ''}.`
    : '';

  return [
    'Você é um extrator especialista de telas de resultados do jogo oficial F1 25 (EA Sports / Codemasters).',
    `Sessão informada pelo usuário: ${sessionLabel}.`,
    roundContext,
    `Quantidade de imagens enviadas: ${imageCount} (quando forem 2 imagens, normalmente representam metade superior e metade inferior da mesma tabela, podendo ter pilotos repetidos na transição).`,
    '',
    'CATÁLOGO OFICIAL DOS 20 PILOTOS DA TEMPORADA 2025 (use EXCLUSIVAMENTE estes valores em driver_id quando identificar o piloto):',
    rosterLines,
    participantsBlock,
    '',
    'INSTRUÇÕES OBRIGATÓRIAS DE EXTRAÇÃO:',
    '1. Extraia todas as linhas da tabela de classificação/corrida visíveis em cada imagem separadamente no array `images` (`image_index`: 1 para a primeira imagem, 2 para a segunda).',
    '2. Mapeie reflexos de TV, foto inclinada, nomes abreviados (ex.: "L. HAMILTON", "BORTOLETO", "COLAPINTO"), códigos de 3 letras (ex.: "HAM", "BOR", "COL") ou gamertags humanas conhecidas diretamente para o `driver_id` exato da lista acima.',
    '3. Se aparecer uma gamertag desconhecida, observe a equipe/cor/logo na linha e verifique qual piloto daquela equipe já apareceu na tabela para deduzir a outra vaga com `confidence` moderada (ex.: 0.78) e explique em `notes`. Se continuar ambíguo ou ilegível, envie `driver_id: ""` (vazio), preserve o texto visto em `raw_driver_text`, preencha `team_hint` e descreva a dúvida em `notes`.',
    '4. Em `status`, use apenas:',
    '   - "FINISHED": concluiu normalmente (tempo total, diferença "+1.234", "+1 Lap" / "+1 Volta", ou tempo de qualifying).',
    '   - "DNF": abandonou ("DNF", "RET", "Não terminou", "NC").',
    '   - "DSQ": desclassificado ("DSQ", "DQ", "Desclassificado").',
    '   - "DNS": não largou ("DNS", "Não largou").',
    '5. Em `fastest_lap`: marque `true` SOMENTE na linha que exibir o ícone roxo de cronômetro / destaque roxo de volta mais rápida da CORRIDA. Em sessão de QUALIFYING, `fastest_lap` deve ser sempre `false`.',
    '6. Se a tela de CORRIDA mostrar claramente uma coluna de posição de largada ("GRID"), preencha `qualifying_position` (1..20); caso contrário envie `0` ou omita o campo.',
    '7. Preencha `confidence` entre 0.0 e 1.0 (use < 0.75 quando houver reflexo forte, desfoque ou dedução indireta de gamertag).',
    '8. Se a imagem não for uma tabela de resultados legível, marque `is_readable: false` e explique em `image_notes`.'
  ].filter(Boolean).join('\n');
}

function extractStructuredGeminiResponse(responseJson, model) {
  const blockReason = responseJson?.promptFeedback?.blockReason;
  if (blockReason) {
    console.error('[GeminiVision] Prompt bloqueado pelo filtro do Gemini', { model, blockReason });
    throw new AppError(
      'VISION_UNREADABLE',
      `A imagem foi bloqueada pelo filtro da API Gemini (${blockReason}).`,
      422,
      { upstreamStatus: 200, model, upstreamMessage: `promptFeedback.blockReason=${blockReason}` }
    );
  }

  const candidate = responseJson?.candidates?.[0];
  const finishReason = candidate?.finishReason || 'UNKNOWN';
  const rawParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];

  // Ignora blocos internos de raciocínio (p.thought === true) em modelos Gemini 2.5 / 3.x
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
    console.error('[GeminiVision] Candidato vazio retornado pelo Gemini', {
      model,
      finishReason,
      candidatesCount: responseJson?.candidates?.length || 0
    });
    throw new AppError(
      'VISION_UNREADABLE',
      'A IA retornou uma resposta vazia para as imagens enviadas.',
      422,
      { upstreamStatus: 200, model, upstreamMessage: `Resposta vazia (finishReason=${finishReason})` }
    );
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // Tenta isolar o objeto JSON principal caso haja texto residual ao redor
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {}
    }

    const snippet = cleaned.replace(/\s+/g, ' ').slice(0, 220);
    console.error('[GeminiVision] Falha ao fazer parse do JSON retornado pelo Gemini', {
      model,
      finishReason,
      snippet
    });
    throw new AppError(
      'VISION_UPSTREAM_ERROR',
      'Não foi possível interpretar o JSON estruturado retornado pela IA. Tente novamente.',
      502,
      {
        upstreamStatus: 200,
        model,
        upstreamMessage: `Falha de parse JSON (finishReason=${finishReason}): ${snippet}`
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
  images = []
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

  // Sanitiza Base64 garantindo string pura sem prefixos data: nem quebras de linha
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

  let geminiPayload = {
    contents: [
      {
        role: 'user',
        parts
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: VISION_RESPONSE_SCHEMA
    }
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  const candidateModels = [configuredModel];
  for (const fb of FALLBACK_FLASH_MODELS) {
    if (!candidateModels.includes(fb)) candidateModels.push(fb);
  }

  const attemptedModels = [];
  let dynamicDiscoveryDone = false;
  let responseJson = null;
  let usedModel = configuredModel;
  let lastNotFoundDetail = '';

  try {
    const requestBodyStr = JSON.stringify(geminiPayload);

    for (let idx = 0; idx < candidateModels.length; idx += 1) {
      const currentModel = candidateModels[idx];
      attemptedModels.push(currentModel);
      usedModel = currentModel;

      const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(currentModel)}:generateContent`;
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: requestBodyStr
      });

      if (response.ok) {
        responseJson = await response.json();
        break;
      }

      const rawErrorText = await response.text();
      const upstreamMessage = summarizeUpstreamErrorBody(rawErrorText);

      // Log explícito no Cloudflare Workers Logs (NUNCA inclui apiKey)
      console.error('[GeminiVision] Erro HTTP na chamada generateContent', {
        model: currentModel,
        upstreamStatus: response.status,
        upstreamMessage
      });

      const isModelNotFound =
        response.status === 404 ||
        (response.status === 400 && /not found|not supported for generateContent|model.*does not exist/i.test(upstreamMessage));

      if (isModelNotFound) {
        lastNotFoundDetail = upstreamMessage;
        if (!dynamicDiscoveryDone) {
          dynamicDiscoveryDone = true;
          const discovered = await discoverActiveFlashModels(apiKey, controller.signal);
          for (const dm of discovered) {
            if (!candidateModels.includes(dm)) {
              candidateModels.push(dm);
            }
          }
        }
        continue;
      }

      const errorDetails = {
        upstreamStatus: response.status,
        model: currentModel,
        upstreamMessage,
        attemptedModels
      };

      if (response.status === 429) {
        throw new AppError(
          'VISION_RATE_LIMIT',
          'Limite temporário de requisições/quota da API Gemini atingido. Aguarde alguns segundos e tente novamente.',
          429,
          errorDetails
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new AppError(
          'VISION_AUTH_ERROR',
          'A API Gemini recusou a chave ou permissão do projeto (verifique GEMINI_API_KEY e restrições da chave).',
          502,
          errorDetails
        );
      }

      if (response.status === 400) {
        throw new AppError(
          'VISION_UNREADABLE',
          'A API Gemini rejeitou o formato da requisição ou da imagem enviada.',
          400,
          errorDetails
        );
      }

      throw new AppError(
        'VISION_UPSTREAM_ERROR',
        `O serviço Gemini Vision retornou erro HTTP ${response.status}. Tente novamente em instantes.`,
        502,
        errorDetails
      );
    }

    if (!responseJson) {
      throw new AppError(
        'VISION_UPSTREAM_ERROR',
        `Nenhum modelo Gemini Flash compatível foi encontrado para esta chave (tentados: ${attemptedModels.join(', ')}).`,
        502,
        {
          upstreamStatus: 404,
          model: usedModel,
          upstreamMessage: lastNotFoundDetail || 'Todos os modelos Flash retornaram 404 Not Found.',
          attemptedModels
        }
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error('[GeminiVision] Exceção de transporte/timeout ao chamar Gemini', {
      model: usedModel,
      errorName: err?.name,
      errorMessage: err?.message || String(err)
    });
    if (err?.name === 'AbortError') {
      throw new AppError(
        'VISION_UPSTREAM_ERROR',
        'A leitura das imagens excedeu o tempo limite (40s). Tente fotos mais recortadas na tabela.',
        504,
        {
          upstreamStatus: 504,
          model: usedModel,
          upstreamMessage: 'Timeout após 40s aguardando generateContent.',
          attemptedModels
        }
      );
    }
    throw new AppError(
      'VISION_UPSTREAM_ERROR',
      'Falha de rede ao consultar o endpoint da API Gemini.',
      502,
      {
        upstreamStatus: null,
        model: usedModel,
        upstreamMessage: err?.message || 'Erro de conexão fetch()',
        attemptedModels
      }
    );
  } finally {
    clearTimeout(timeout);
    geminiPayload = null;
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

  const structured = extractStructuredGeminiResponse(responseJson, usedModel);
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
        upstreamMessage: imgNotes || 'entries=[] nas imagens processadas'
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
