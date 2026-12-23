// Integração oficial com a API REST do Gemini Vision (generateContent) em memória.
// As imagens recebidas nunca são gravadas em SQLite, KV, R2 ou disco e têm suas
// referências descartadas imediatamente após a resposta da API.

import { DRIVERS_2025, TEAMS_BY_ID } from '../../shared/grid-2025.mjs';
import {
  normalizeCaptureScope,
  validateVisionUploadDescriptor,
  mergeVisionExtractions
} from '../../shared/vision-contract.mjs';
import { AppError } from './protocol.mjs';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_TIMEOUT_MS = 38000;

const VISION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    detected_session_type: {
      type: 'STRING',
      enum: ['RACE', 'QUALIFYING', 'UNKNOWN']
    },
    general_notes: {
      type: 'STRING',
      nullable: true
    },
    images: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          image_index: { type: 'INTEGER' },
          is_readable: { type: 'BOOLEAN' },
          image_notes: { type: 'STRING', nullable: true },
          entries: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                position: { type: 'INTEGER' },
                driver_id: { type: 'STRING', nullable: true },
                raw_driver_text: { type: 'STRING' },
                team_hint: { type: 'STRING', nullable: true },
                qualifying_position: { type: 'INTEGER', nullable: true },
                status: {
                  type: 'STRING',
                  enum: ['FINISHED', 'DNF', 'DSQ', 'DNS']
                },
                fastest_lap: { type: 'BOOLEAN' },
                confidence: { type: 'NUMBER' },
                notes: { type: 'STRING', nullable: true }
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
    '3. Se aparecer uma gamertag de jogador humano desconhecida, observe a equipe/cor/logo na linha e verifique qual piloto daquela equipe já apareceu na tabela para deduzir a outra vaga com `confidence` moderada (ex.: 0.78) e explique em `notes`. Se continuar ambíguo ou ilegível, defina `driver_id` como `null`, preserve o texto visto em `raw_driver_text`, preencha `team_hint` e descreva a dúvida em `notes`.',
    '4. Em `status`, use apenas:',
    '   - "FINISHED": concluiu normalmente (tempo total, diferença "+1.234", "+1 Lap" / "+1 Volta", ou tempo de qualifying).',
    '   - "DNF": abandonou ("DNF", "RET", "Não terminou", "NC").',
    '   - "DSQ": desclassificado ("DSQ", "DQ", "Desclassificado").',
    '   - "DNS": não largou ("DNS", "Não largou").',
    '5. Em `fastest_lap`: marque `true` SOMENTE na linha que exibir o ícone roxo de cronômetro / destaque roxo de volta mais rápida da CORRIDA (ou se a coluna de melhor volta da corrida estiver destacada em roxo). Em sessão de QUALIFYING, `fastest_lap` deve ser sempre `false`.',
    '6. Se a tela de CORRIDA também mostrar claramente uma coluna de posição de largada ("GRID"), preencha `qualifying_position` (1..20); caso contrário retorne `null`.',
    '7. Preencha `confidence` entre 0.0 e 1.0 (use < 0.75 quando houver reflexo forte, desfoque ou dedução indireta de gamertag).',
    '8. Se a imagem não for uma tabela de resultados legível, marque `is_readable: false` e explique em `image_notes`.'
  ].filter(Boolean).join('\n');
}

function parseStructuredGeminiJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) {
    throw new AppError('VISION_UNREADABLE', 'A IA retornou uma resposta vazia para as imagens enviadas.', 422);
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new AppError(
      'VISION_UPSTREAM_ERROR',
      'Não foi possível interpretar o JSON estruturado retornado pela IA. Tente novamente.',
      502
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
  const apiKey = String(env?.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new AppError(
      'GEMINI_KEY_MISSING',
      'A variável secreta GEMINI_API_KEY não está configurada no servidor Cloudflare Workers.',
      503
    );
  }

  const model = String(env?.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
  const normalizedScope = normalizeCaptureScope(captureScope);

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
  let responseJson = null;

  try {
    const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
    const response = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(geminiPayload)
    });

    // Descarta referências em memória aos buffers base64 imediatamente após o envio da requisição
    geminiPayload = null;
    for (const part of parts) {
      if (part.inlineData) {
        part.inlineData.data = '';
      }
    }
    for (const img of images) {
      img.base64Data = '';
    }

    if (!response.ok) {
      let upstreamDetail = '';
      try {
        const errBody = await response.json();
        upstreamDetail = errBody?.error?.message || '';
      } catch {}

      if (response.status === 429) {
        throw new AppError(
          'VISION_RATE_LIMIT',
          'Limite temporário de requisições da API Gemini atingido. Aguarde alguns segundos e tente novamente.',
          429
        );
      }
      if (response.status === 401 || response.status === 403) {
        throw new AppError(
          'VISION_AUTH_ERROR',
          'A chave GEMINI_API_KEY foi recusada pela API Gemini. Confira o secret configurado na Cloudflare.',
          502
        );
      }
      if (response.status === 400) {
        throw new AppError(
          'VISION_UNREADABLE',
          upstreamDetail
            ? `A API Gemini não conseguiu processar a imagem (${upstreamDetail}).`
            : 'Formato ou conteúdo de imagem rejeitado pela análise visual.',
          400
        );
      }
      throw new AppError(
        'VISION_UPSTREAM_ERROR',
        'O serviço Gemini Vision respondeu com falha temporária. Tente novamente em instantes.',
        502
      );
    }

    responseJson = await response.json();
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err?.name === 'AbortError') {
      throw new AppError(
        'VISION_UPSTREAM_ERROR',
        'A leitura das imagens excedeu o tempo limite. Tente enviar fotos mais recortadas na tabela de resultados.',
        504
      );
    }
    throw new AppError(
      'VISION_UPSTREAM_ERROR',
      'Falha de conexão ao consultar o Gemini Vision. Tente novamente em instantes.',
      502
    );
  } finally {
    clearTimeout(timeout);
    geminiPayload = null;
    for (const img of images) {
      if (img && typeof img === 'object') {
        img.base64Data = '';
      }
    }
  }

  const candidateText =
    responseJson?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('') || '';

  const structured = parseStructuredGeminiJson(candidateText);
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
    throw new AppError(
      'VISION_UNREADABLE',
      imgNotes
        ? `Nenhuma linha de resultado foi encontrada (${imgNotes}). Envie uma foto nítida da tabela do F1 25.`
        : 'Nenhuma posição de piloto foi identificada nas imagens enviadas. Verifique se a tabela de resultados do F1 25 está visível.',
      422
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
    model,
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
