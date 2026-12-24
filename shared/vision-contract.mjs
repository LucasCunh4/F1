// Contratos de dados, normalização de nomes, motor de deduplicação e geração de grade
// de conferência para leitura real de resultados por imagem com Gemini Vision (1 ou 2 fotos).
// IMPORTANTE: As imagens nunca são persistidas em banco ou storage; são processadas
// estritamente em memória e descartadas logo após extrair o JSON estruturado.

import { DRIVERS_2025 } from './grid-2025.mjs';
import { GRID_SIZE, RACE_STATUSES, normalizeFastestLapTime } from './scoring.mjs';

export const MAX_VISION_IMAGES = 2;
export const MAX_RAW_IMAGE_BYTES = 25 * 1024 * 1024; // Aceita foto original da câmera até 25 MB antes da compressão via canvas
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // Máximo 6 MB por imagem já comprimida enviada ao Worker
export const LOW_CONFIDENCE_THRESHOLD = 0.75;

export const ACCEPTED_IMAGE_MIMES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]);

export const VISION_CAPTURE_SCOPES = Object.freeze([
  {
    id: 'RACE',
    label: 'Corrida Principal',
    description: 'Posições finais (1º–20º), status FINISHED/DNF/DSQ/DNS e volta mais rápida'
  },
  {
    id: 'QUALIFYING',
    label: 'Classificação (Qualifying)',
    description: 'Grid de largada (1º–20º) e destaque de Pole Position'
  }
]);

const ACCEPTED_SCOPE_IDS = new Set(['RACE', 'QUALIFYING', 'QUALIFYING_AND_RACE']);

export const VISION_PIPELINE_STEPS = Object.freeze([
  'Redimensionamento e compressão no cliente via <canvas> (máx. 1280px, JPEG 0.78) mantendo nomes e tempos nítidos.',
  'Envio temporário em memória de 1 ou 2 fotos ao endpoint /v1/vision/prepare no Cloudflare Worker.',
  'Extração estruturada com Gemini Vision (schema JSON estrito + catálogo oficial dos 20 pilotos de 2025).',
  'Descarte imediato dos bytes das imagens da memória logo após montar o JSON de resposta (zero persistência).',
  'Deduplicação automática por driver_id entre as 2 fotos e detecção de conflitos, lacunas e baixa confiança.',
  'Preenchimento automático da grade editável de conferência com destaque visual nos itens que exigem revisão.'
]);

export function normalizeCaptureScope(scope) {
  const up = String(scope || 'RACE').toUpperCase();
  if (up === 'QUALIFYING') return 'QUALIFYING';
  return 'RACE';
}

export function normalizeTextToken(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.\s_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Associa o identificador, nome, abreviação ou gamertag reconhecido na tela do F1 25
 * ao driver_id oficial da temporada 2025.
 */
export function resolveDriverIdFromText(rawName, drivers = DRIVERS_2025, participants = []) {
  const token = normalizeTextToken(rawName);
  if (!token || token === 'unidentified' || token === 'unknown' || token === 'null') {
    return null;
  }

  // 1. Associação prioritária com nome exato nas fotos (photoName / name) dos participantes humanos
  if (Array.isArray(participants) && participants.length > 0) {
    for (const p of participants) {
      const pDriverId = p?.driverId || p?.driver_id;
      if (!pDriverId || !drivers.some((d) => d.id === pDriverId)) continue;
      const candidates = [p?.photoName, p?.photo_name, p?.name]
        .map((val) => normalizeTextToken(val))
        .filter((val) => val.length >= 2);
      for (const candidate of candidates) {
        if (token === candidate) {
          return pDriverId;
        }
      }
    }
    for (const p of participants) {
      const pDriverId = p?.driverId || p?.driver_id;
      if (!pDriverId || !drivers.some((d) => d.id === pDriverId)) continue;
      const candidates = [p?.photoName, p?.photo_name, p?.name]
        .map((val) => normalizeTextToken(val))
        .filter((val) => val.length >= 3);
      const tokenWords = token.split(' ');
      for (const candidate of candidates) {
        if (tokenWords.includes(candidate) || token.includes(candidate)) {
          return pDriverId;
        }
      }
    }
  }

  // 2. Associação direta com catálogo oficial de pilotos 2025
  for (const driver of drivers) {
    if (normalizeTextToken(driver.id) === token) return driver.id;
    if (normalizeTextToken(driver.name) === token) return driver.id;
    if (normalizeTextToken(driver.code) === token) return driver.id;
    const surname = normalizeTextToken(driver.name.split(' ').slice(-1)[0]);
    if (surname === token) return driver.id;
    if (Array.isArray(driver.aliases)) {
      for (const alias of driver.aliases) {
        if (normalizeTextToken(alias) === token) return driver.id;
      }
    }
  }

  // 3. Busca por sobrenome contido na string (ex.: "44 L. HAMILTON" ou "PIASTRI +1.234")
  const words = token.split(' ');
  for (const driver of drivers) {
    const surname = normalizeTextToken(driver.name.split(' ').slice(-1)[0]);
    if (surname.length >= 4 && (words.includes(surname) || token.includes(surname))) {
      return driver.id;
    }
  }

  return null;
}

/**
 * Combina os resultados extraídos de 1 ou 2 imagens da mesma sessão:
 * - Ordena por posição.
 * - Elimina duplicações por driver_id quando o mesmo piloto aparece na transição entre Foto 1 e Foto 2 na mesma posição.
 * - Gera warnings explícitos para: mesmo piloto em posições diferentes, dois pilotos na mesma posição,
 *   posições faltantes no meio do grid, nome ilegível/não identificado, baixa confiança e múltiplas voltas mais rápidas.
 * - Monta uma proposta completa de 20 posições (conferenceGrid) pronta para revisão humana.
 */
export function mergeVisionExtractions(imagePayloads, drivers = DRIVERS_2025, options = {}) {
  if (!Array.isArray(imagePayloads) || imagePayloads.length === 0 || imagePayloads.length > MAX_VISION_IMAGES) {
    throw new Error(`Envie entre 1 e ${MAX_VISION_IMAGES} extrações de imagem para combinação.`);
  }

  const participants = Array.isArray(options.participants) ? options.participants : [];
  const participantsByDriver = new Map(
    participants.map((p) => [p?.driverId || p?.driver_id, p])
  );
  const driversById = new Map(drivers.map((d) => [d.id, d]));

  const byDriverId = new Map();
  const byPosition = new Map();
  const unidentifiedByPosition = new Map();
  const warnings = [];

  imagePayloads.forEach((payload, imageIndex) => {
    const sourceImage = Number(payload?.image_index ?? payload?.imageIndex ?? (imageIndex + 1));
    if (payload?.is_readable === false) {
      warnings.push({
        type: 'UNREADABLE_IMAGE',
        severity: 'error',
        sourceImage,
        message: payload?.image_notes
          ? `Imagem ${sourceImage} difícil de ler: ${payload.image_notes}`
          : `A Imagem ${sourceImage} não pôde ser lida com clareza. Verifique foco, enquadramento ou reflexo.`
      });
    }

    const rawEntries = Array.isArray(payload?.entries)
      ? payload.entries
      : (Array.isArray(payload?.rows) ? payload.rows : []);

    rawEntries.forEach((rawRow, rowIndex) => {
      const position = Number(rawRow.position);
      const rawText = String(
        rawRow.raw_driver_text ?? rawRow.driverName ?? rawRow.rawText ?? rawRow.driver_id ?? ''
      ).trim();

      const candidateId =
        resolveDriverIdFromText(rawRow.driver_id ?? rawRow.driverId, drivers, participants) ||
        resolveDriverIdFromText(rawText, drivers, participants);

      const rawStatus = String(rawRow.status || 'FINISHED').toUpperCase();
      const status = RACE_STATUSES.includes(rawStatus) ? rawStatus : 'FINISHED';
      const fastestLap = status === 'DSQ' ? false : Boolean(rawRow.fastest_lap ?? rawRow.fastestLap);
      const isHumanCandidate = Boolean(candidateId && participantsByDriver.has(candidateId));
      const bestLapTime = isHumanCandidate
        ? normalizeFastestLapTime(rawRow.best_lap_time ?? rawRow.bestLapTime)
        : null;
      const confidence = typeof rawRow.confidence === 'number'
        ? Math.max(0, Math.min(1, Number(rawRow.confidence)))
        : 1;
      const notes = rawRow.notes ? String(rawRow.notes).trim() : '';
      const rawQualPos = rawRow.qualifying_position ?? rawRow.qualifyingPosition ?? null;
      const qualifyingPosition =
        Number.isInteger(Number(rawQualPos)) && Number(rawQualPos) >= 1 && Number(rawQualPos) <= GRID_SIZE
          ? Number(rawQualPos)
          : null;

      if (!Number.isInteger(position) || position < 1 || position > GRID_SIZE) {
        warnings.push({
          type: 'INVALID_POSITION',
          severity: 'warning',
          sourceImage,
          rowIndex,
          rawText,
          message: `Posição inválida ou ilegível na Imagem ${sourceImage}${rawText ? ` ("${rawText}")` : ''}.`
        });
        return;
      }

      if (!candidateId) {
        const hint = rawRow.team_hint ? ` (${rawRow.team_hint})` : '';
        warnings.push({
          type: 'UNREADABLE_DRIVER',
          severity: 'error',
          sourceImage,
          position,
          rawText,
          message: `Posição ${position}º (Imagem ${sourceImage}): piloto não identificado com segurança${rawText ? ` — lido "${rawText}"${hint}` : ''}.${notes ? ` ${notes}` : ''}`
        });
        if (!byPosition.has(position) && !unidentifiedByPosition.has(position)) {
          unidentifiedByPosition.set(position, {
            position,
            rawText,
            teamHint: rawRow.team_hint || null,
            qualifyingPosition,
            status,
            fastestLap,
            confidence,
            notes,
            sourceImage
          });
        }
        return;
      }

      const driverLabel = driversById.get(candidateId)?.name || candidateId;
      const existingDriver = byDriverId.get(candidateId);

      if (existingDriver) {
        // Sobreposição esperada na transição entre Foto 1 e Foto 2 na mesma posição: deduplica!
        if (existingDriver.position === position) {
          if (existingDriver.status !== status) {
            warnings.push({
              type: 'STATUS_CONFLICT',
              severity: 'warning',
              position,
              driverId: candidateId,
              sourceImages: Array.from(new Set([...existingDriver.deduplicatedFromImages, sourceImage])),
              message: `${driverLabel} (${position}º) apareceu com status divergentes entre as fotos (${existingDriver.status} vs ${status}).`
            });
            if (confidence > existingDriver.confidence) {
              existingDriver.status = status;
            }
          }
          existingDriver.fastestLap = existingDriver.fastestLap || fastestLap;
          if (!existingDriver.bestLapTime && bestLapTime) {
            existingDriver.bestLapTime = bestLapTime;
          }
          existingDriver.confidence = Math.max(existingDriver.confidence, confidence);
          if (!existingDriver.qualifyingPosition && qualifyingPosition) {
            existingDriver.qualifyingPosition = qualifyingPosition;
          }
          if (notes && !existingDriver.notes.includes(notes)) {
            existingDriver.notes = existingDriver.notes ? `${existingDriver.notes} · ${notes}` : notes;
          }
          existingDriver.deduplicatedFromImages = Array.from(
            new Set([...existingDriver.deduplicatedFromImages, sourceImage])
          );
          return;
        }

        // Conflito real: mesmo piloto reconhecido em posições diferentes
        warnings.push({
          type: 'DRIVER_CONFLICT',
          severity: 'error',
          driverId: candidateId,
          positions: [existingDriver.position, position],
          sourceImages: Array.from(new Set([...existingDriver.deduplicatedFromImages, sourceImage])),
          message: `Conflito de piloto: ${driverLabel} apareceu em ${existingDriver.position}º e em ${position}º.`
        });
        return;
      }

      const occupantDriverId = byPosition.get(position);
      if (occupantDriverId && occupantDriverId !== candidateId) {
        const occupantLabel = driversById.get(occupantDriverId)?.name || occupantDriverId;
        warnings.push({
          type: 'POSITION_CONFLICT',
          severity: 'error',
          position,
          drivers: [occupantDriverId, candidateId],
          sourceImage,
          message: `Conflito na ${position}ª posição: ${occupantLabel} e ${driverLabel} foram lidos no mesmo lugar.`
        });
        return;
      }

      // Se havia registro não identificado provisório nesta posição, a leitura identificada assume o lugar
      unidentifiedByPosition.delete(position);

      if (confidence < LOW_CONFIDENCE_THRESHOLD) {
        warnings.push({
          type: 'LOW_CONFIDENCE',
          severity: 'warning',
          position,
          driverId: candidateId,
          sourceImage,
          confidence,
          message: `Confiança reduzida (${Math.round(confidence * 100)}%) em ${position}º — ${driverLabel}${notes ? `: ${notes}` : '. Confira na grade.'}`
        });
      }

      const normalizedEntry = {
        driverId: candidateId,
        rawText,
        position,
        qualifyingPosition,
        status,
        fastestLap,
        bestLapTime,
        confidence,
        notes,
        deduplicatedFromImages: [sourceImage]
      };

      byDriverId.set(candidateId, normalizedEntry);
      byPosition.set(position, candidateId);
    });
  });

  const mergedRows = Array.from(byDriverId.values()).sort((a, b) => a.position - b.position);
  const isSingleImage = imagePayloads.length === 1;

  const getLabelForDriver = (driverId) => {
    const human = participantsByDriver.get(driverId);
    if (human) return `🇧🇷 ${human.photoName || human.photo_name || human.name}`;
    return driversById.get(driverId)?.name || driverId;
  };

  // Detecta múltiplas voltas mais rápidas marcadas nas imagens
  const fastestLapDrivers = mergedRows.filter((r) => r.fastestLap).map((r) => r.driverId);
  if (fastestLapDrivers.length > 1) {
    const names = fastestLapDrivers.map((id) => getLabelForDriver(id)).join(', ');
    warnings.push({
      type: 'MULTIPLE_FASTEST_LAPS',
      severity: 'warning',
      drivers: fastestLapDrivers,
      message: `Mais de um piloto foi marcado com volta mais rápida (${names}). Mantenha apenas um.`
    });
  }

  // Detecta posições faltantes no meio do grid (entre 1º e a maior posição efetivamente lida)
  const occupiedPositions = new Set([
    ...mergedRows.map((r) => r.position),
    ...unidentifiedByPosition.keys()
  ]);
  const sortedPositions = Array.from(occupiedPositions).sort((a, b) => a - b);
  const maxExtractedPosition = sortedPositions.length > 0 ? sortedPositions[sortedPositions.length - 1] : 0;
  const missingMiddlePositions = [];

  if (sortedPositions.length >= 2) {
    const minPos = sortedPositions[0];
    for (let pos = 1; pos <= maxExtractedPosition; pos += 1) {
      if (!occupiedPositions.has(pos)) {
        missingMiddlePositions.push(pos);
      }
    }
    if (missingMiddlePositions.length > 0 && (minPos > 1 || missingMiddlePositions.some((p) => p < maxExtractedPosition))) {
      warnings.push({
        type: 'MISSING_POSITIONS',
        severity: 'warning',
        positions: missingMiddlePositions,
        message: `Posições faltantes na sequência extraída: ${missingMiddlePositions.map((p) => `${p}º`).join(', ')}. Confira se alguma linha ficou fora do enquadramento.`
      });
    }
  } else if (sortedPositions.length === 1 && sortedPositions[0] > 1) {
    for (let pos = 1; pos < sortedPositions[0]; pos += 1) {
      missingMiddlePositions.push(pos);
    }
    warnings.push({
      type: 'MISSING_POSITIONS',
      severity: 'warning',
      positions: missingMiddlePositions,
      message: `Posições faltantes antes do ${sortedPositions[0]}º lugar: ${missingMiddlePositions.map((p) => `${p}º`).join(', ')}.`
    });
  }

  // Em foto única, alerta se faltaram posições dentro do Top 10 pontuável (ex.: foto cortada antes do 10º)
  if (isSingleImage && maxExtractedPosition > 0 && maxExtractedPosition < 10) {
    const missingTop10 = [];
    for (let pos = maxExtractedPosition + 1; pos <= 10; pos += 1) {
      missingTop10.push(pos);
    }
    if (missingTop10.length > 0) {
      warnings.push({
        type: 'MISSING_TOP10_POSITIONS',
        severity: 'warning',
        positions: missingTop10,
        message: `A foto única parou no ${maxExtractedPosition}º lugar. Revise as posições restantes do Top 10 (${missingTop10.map((p) => `${p}º`).join(', ')}).`
      });
    }
  }

  // Monta grade completa de 20 posições pronta para a conferência editável no frontend
  const usedDriverIds = new Set(mergedRows.map((r) => r.driverId));
  const remainingDrivers = drivers.map((d) => d.id).filter((id) => !usedDriverIds.has(id));
  let remainingCursor = 0;

  const warningsByPosition = new Map();
  const warningsByDriver = new Map();
  for (const w of warnings) {
    if (Number.isInteger(w.position)) {
      if (!warningsByPosition.has(w.position)) warningsByPosition.set(w.position, []);
      warningsByPosition.get(w.position).push(w.message);
    }
    if (w.driverId) {
      if (!warningsByDriver.has(w.driverId)) warningsByDriver.set(w.driverId, []);
      warningsByDriver.get(w.driverId).push(w.message);
    }
    if (Array.isArray(w.positions)) {
      for (const p of w.positions) {
        if (!warningsByPosition.has(p)) warningsByPosition.set(p, []);
        warningsByPosition.get(p).push(w.message);
      }
    }
  }

  const rowsByPos = new Map(mergedRows.map((r) => [r.position, r]));
  const conferenceGrid = [];
  let autoFilledTailCount = 0;

  for (let pos = 1; pos <= GRID_SIZE; pos += 1) {
    const matched = rowsByPos.get(pos);
    const unid = unidentifiedByPosition.get(pos);

    if (matched) {
      const rowWarnings = [
        ...(warningsByPosition.get(pos) || []),
        ...(warningsByDriver.get(matched.driverId) || [])
      ];
      const uniqueRowWarnings = Array.from(new Set(rowWarnings));
      const isHuman = participantsByDriver.has(matched.driverId);
      conferenceGrid.push({
        position: pos,
        driverId: matched.driverId,
        qualifyingPosition: null,
        status: matched.status,
        fastestLap: matched.status === 'DSQ' ? false : matched.fastestLap,
        bestLapTime: isHuman ? (matched.bestLapTime || null) : null,
        aiExtracted: true,
        autoFilled: false,
        confidence: matched.confidence,
        rawText: matched.rawText,
        notes: matched.notes || '',
        deduplicated: matched.deduplicatedFromImages.length > 1,
        needsReview: uniqueRowWarnings.length > 0 || matched.confidence < LOW_CONFIDENCE_THRESHOLD,
        warningMessages: uniqueRowWarnings
      });
    } else {
      const fallbackDriverId = remainingDrivers[remainingCursor] || drivers[pos - 1]?.id;
      remainingCursor += 1;

      const isSingleImageTailZeroPts = isSingleImage && !unid && pos > maxExtractedPosition && pos > 10;
      if (isSingleImageTailZeroPts) {
        autoFilledTailCount += 1;
        conferenceGrid.push({
          position: pos,
          driverId: fallbackDriverId,
          qualifyingPosition: null,
          status: 'FINISHED',
          fastestLap: false,
          bestLapTime: null,
          aiExtracted: false,
          autoFilled: true,
          confidence: 1,
          rawText: '',
          notes: '',
          deduplicated: false,
          needsReview: false,
          warningMessages: []
        });
      } else {
        const posWarnings = warningsByPosition.get(pos) || [];
        const defaultMsg = unid
          ? `Não identificado na foto${unid.rawText ? ` (lido: "${unid.rawText}")` : ''} — selecione o piloto correto.`
          : 'Posição não constava nas imagens — revise o piloto.';
        const uniqueRowWarnings = Array.from(new Set(posWarnings.length ? posWarnings : [defaultMsg]));

        conferenceGrid.push({
          position: pos,
          driverId: fallbackDriverId,
          qualifyingPosition: null,
          status: unid?.status || 'FINISHED',
          fastestLap: unid?.status === 'DSQ' ? false : Boolean(unid?.fastestLap),
          bestLapTime: null,
          aiExtracted: false,
          autoFilled: Boolean(isSingleImage && !unid && pos > maxExtractedPosition),
          confidence: unid?.confidence ?? 0,
          rawText: unid?.rawText || '',
          notes: unid?.notes || '',
          deduplicated: false,
          needsReview: true,
          warningMessages: uniqueRowWarnings
        });
      }
    }
  }

  // Aviso discreto informativo sobre preenchimento automático na regra de 1 imagem
  if (isSingleImage && autoFilledTailCount > 0) {
    warnings.push({
      type: 'SINGLE_IMAGE_AUTOFILLED',
      severity: 'info',
      autoFilledCount: autoFilledTailCount,
      message: `${autoFilledTailCount} piloto(s) fora da imagem preenchido(s) automaticamente como FINISHED (0 pts).`
    });
  } else if (!isSingleImage && mergedRows.length > 0 && mergedRows.length < GRID_SIZE && missingMiddlePositions.length === 0) {
    warnings.push({
      type: 'INCOMPLETE_GRID',
      severity: 'info',
      extractedCount: mergedRows.length,
      message: `Foram identificados ${mergedRows.length} de ${GRID_SIZE} pilotos nas fotos enviadas. As vagas restantes foram preenchidas na grade para revisão.`
    });
  }

  // Resolve piloto e tempo da volta mais rápida (sempre, independentemente do ponto extra estar ativo ou não)
  let resolvedFastestLapDriverId = null;
  for (const row of conferenceGrid) {
    if (row.fastestLap) {
      if (!resolvedFastestLapDriverId && row.status !== 'DSQ') {
        resolvedFastestLapDriverId = row.driverId;
      } else {
        row.fastestLap = false;
        row.needsReview = true;
      }
    }
  }

  if (!resolvedFastestLapDriverId && options.detectedFastestLapDriverId) {
    const candidateFlDriver = resolveDriverIdFromText(
      options.detectedFastestLapDriverId,
      drivers,
      participants
    );
    if (candidateFlDriver) {
      const targetRow = conferenceGrid.find((r) => r.driverId === candidateFlDriver && r.status !== 'DSQ');
      if (targetRow) {
        targetRow.fastestLap = true;
        resolvedFastestLapDriverId = candidateFlDriver;
      }
    }
  }

  let resolvedFastestLapTime = normalizeFastestLapTime(options.detectedFastestLapTime);

  // Sincroniza tempo da volta mais rápida oficial com o bestLapTime se o autor for humano
  if (resolvedFastestLapDriverId && participantsByDriver.has(resolvedFastestLapDriverId)) {
    const flHumanRow = conferenceGrid.find((r) => r.driverId === resolvedFastestLapDriverId);
    if (flHumanRow) {
      if (resolvedFastestLapTime && !flHumanRow.bestLapTime) {
        flHumanRow.bestLapTime = resolvedFastestLapTime;
      } else if (!resolvedFastestLapTime && flHumanRow.bestLapTime) {
        resolvedFastestLapTime = flHumanRow.bestLapTime;
      }
    }
  }

  if (options.checkFastestLapWarnings === true) {
    if (!resolvedFastestLapDriverId) {
      warnings.push({
        type: 'FASTEST_LAP_MISSING',
        severity: 'warning',
        message: 'Volta mais rápida não identificada nas imagens — defina piloto e tempo manualmente abaixo.'
      });
    } else if (!resolvedFastestLapTime) {
      warnings.push({
        type: 'FASTEST_LAP_TIME_MISSING',
        severity: 'warning',
        driverId: resolvedFastestLapDriverId,
        message: 'Tempo da volta mais rápida não identificado nas imagens — preencha manualmente abaixo.'
      });
    }

    // Aviso discreto se algum jogador humano visível na captura ficou com melhor volta ilegível
    const missingHumanBestLaps = conferenceGrid
      .filter((r) => r.aiExtracted && participantsByDriver.has(r.driverId) && !r.bestLapTime && r.status !== 'DNS')
      .map((r) => getLabelForDriver(r.driverId));

    if (missingHumanBestLaps.length > 0) {
      warnings.push({
        type: 'HUMAN_BEST_LAP_MISSING',
        severity: 'info',
        message: `Melhor volta pessoal não lida para: ${missingHumanBestLaps.join(', ')}. Você pode preencher na grade abaixo.`
      });
    }
  }

  const blockingWarnings = warnings.filter((w) => w.severity === 'error' || w.severity === 'warning');

  return {
    rows: mergedRows,
    warnings,
    issues: blockingWarnings,
    missingMiddlePositions,
    conferenceGrid,
    extractedCount: mergedRows.length,
    autoFilledCount: autoFilledTailCount,
    fastestLapDriverId: resolvedFastestLapDriverId,
    fastestLapTime: resolvedFastestLapTime,
    requiresHumanReview: blockingWarnings.length > 0 || (!isSingleImage && mergedRows.length < GRID_SIZE),
    completeGrid: (mergedRows.length === GRID_SIZE || (isSingleImage && maxExtractedPosition >= 10)) && blockingWarnings.length === 0
  };
}

/**
 * Resolve a etapa detectada pela IA a partir do detected_round_id ou do texto bruto
 * lido no canto superior esquerdo da tela (PT/EN, diferenciando pistas invertidas/reverse).
 */
export function resolveDetectedRound({ detectedRoundId = null, detectedTrackName = '', rounds = [] } = {}) {
  const cleanedTrack = String(detectedTrackName || '').trim();
  const list = Array.isArray(rounds) ? rounds : [];
  if (list.length === 0) {
    return { detectedRoundId: null, detectedTrackName: cleanedTrack || null };
  }

  const rawId = String(detectedRoundId || '').trim();
  if (rawId && rawId.toLowerCase() !== 'null' && rawId.toLowerCase() !== 'none') {
    const exact = list.find((r) => r.id === rawId);
    if (exact) {
      return { detectedRoundId: exact.id, detectedTrackName: cleanedTrack || null };
    }
  }

  if (!cleanedTrack) {
    return { detectedRoundId: null, detectedTrackName: null };
  }

  const trackToken = normalizeTextToken(cleanedTrack);
  if (!trackToken) {
    return { detectedRoundId: null, detectedTrackName: cleanedTrack };
  }

  const isReverseMentioned = /\b(reverse|invertid[ao]|reversed|rev)\b/.test(trackToken);
  // Ordena priorizando etapas abertas (não concluídas)
  const orderedRounds = [
    ...list.filter((r) => r.isOpen !== false && r.status !== 'COMPLETED'),
    ...list.filter((r) => r.isOpen === false || r.status === 'COMPLETED')
  ];

  let bestRound = null;
  let bestScore = 0;

  for (const round of orderedRounds) {
    const roundInverted = Boolean(round.isInverted);
    if (roundInverted !== isReverseMentioned) continue;

    const rawCandidates = [
      round.shortName,
      round.circuitName,
      round.grandPrix,
      round.country,
      ...(Array.isArray(round.aliases) ? round.aliases : [])
    ]
      .map((val) => normalizeTextToken(val))
      .filter((val) => val.length >= 3);

    for (const cand of rawCandidates) {
      let score = 0;
      if (trackToken === cand) {
        score = 100 + cand.length;
      } else if (trackToken.includes(cand)) {
        score = 60 + cand.length;
      } else if (cand.includes(trackToken) && trackToken.length >= 4) {
        score = 40 + trackToken.length;
      }
      if (score > bestScore) {
        bestScore = score;
        bestRound = round;
      }
    }
  }

  return {
    detectedRoundId: bestRound ? bestRound.id : null,
    detectedTrackName: cleanedTrack
  };
}

export function validateVisionUploadDescriptor(payload, { requireImageData = false } = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload de envio de imagem inválido.');
  }
  const { roundId, captureScope, images } = payload;
  if (roundId !== undefined && roundId !== null && roundId !== '' && typeof roundId !== 'string') {
    throw new Error('Identificador de etapa inválido.');
  }
  if (captureScope !== undefined && !ACCEPTED_SCOPE_IDS.has(String(captureScope || 'RACE'))) {
    throw new Error('Tipo de sessão inválido.');
  }
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_VISION_IMAGES) {
    throw new Error(`Selecione 1 ou ${MAX_VISION_IMAGES} imagens antes de continuar.`);
  }
  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    if (!img || typeof img !== 'object') {
      throw new Error(`Dados inválidos na imagem ${i + 1}.`);
    }
    if (img.mimeType && !ACCEPTED_IMAGE_MIMES.includes(img.mimeType)) {
      throw new Error(`Formato não suportado na imagem ${i + 1} (${img.mimeType}).`);
    }
    if (typeof img.sizeBytes !== 'number' || img.sizeBytes <= 0 || img.sizeBytes > MAX_IMAGE_BYTES) {
      throw new Error(`A imagem ${i + 1} excede o limite de ${(MAX_IMAGE_BYTES / (1024 * 1024)).toFixed(0)} MB após compressão.`);
    }
    if (requireImageData) {
      if (typeof img.base64Data !== 'string' || img.base64Data.length < 32) {
        throw new Error(`Conteúdo da imagem ${i + 1} ausente ou corrompido.`);
      }
      const approxBytes = Math.ceil((img.base64Data.length * 3) / 4);
      if (approxBytes > MAX_IMAGE_BYTES) {
        throw new Error(`O payload da imagem ${i + 1} excede ${(MAX_IMAGE_BYTES / (1024 * 1024)).toFixed(0)} MB.`);
      }
    }
  }
  return true;
}
