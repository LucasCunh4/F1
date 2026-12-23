// Contratos de dados, normalização de nomes e motor de deduplicação para leitura
// futura de resultados por imagem com Gemini Vision (até 2 fotos por etapa).
// IMPORTANTE: As imagens nunca são persistidas em banco ou storage; são descartadas
// imediatamente após extração do JSON estruturado em memória.

import { DRIVERS_2025 } from './grid-2025.mjs';
import { GRID_SIZE, RACE_STATUSES } from './scoring.mjs';

export const MAX_VISION_IMAGES = 2;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB por foto
export const ACCEPTED_IMAGE_MIMES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif'
]);

export const VISION_CAPTURE_SCOPES = Object.freeze([
  { id: 'RACE', label: 'Corrida Principal', description: 'Posições finais, DNF/DSQ e volta mais rápida' },
  { id: 'QUALIFYING', label: 'Classificação (Qualifying)', description: 'Grid de largada (1º ao 20º) e Pole Position' },
  { id: 'QUALIFYING_AND_RACE', label: 'Fluxo Unificado da Etapa', description: 'Conferência conjunta de largada e corrida' }
]);

export const VISION_PIPELINE_STEPS = Object.freeze([
  'Seleção da etapa e captura/upload de até 2 fotografias (ex.: metade superior 1º–10º e inferior 11º–20º).',
  'Envio temporário em memória ao backend Cloudflare Worker sem gravação em disco ou banco.',
  'Extração estruturada via Gemini Vision (piloto, posição, status FINISHED/DNF/DSQ/DNS e volta mais rápida).',
  'Descarte imediato dos bytes das imagens em memória logo após a resposta estruturada.',
  'Combinação e deduplicação automática pelo driver_id (eliminando sobreposição entre as 2 fotos e sinalizando conflitos).',
  'Tela de conferência humana antes da gravação transacional no SQLite e recálculo em tempo real.'
]);

export function normalizeTextToken(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Associa o nome lido na tela do jogo F1 25 ao identificador único do piloto de 2025.
 */
export function resolveDriverIdFromText(rawName, drivers = DRIVERS_2025) {
  const token = normalizeTextToken(rawName);
  if (!token) return null;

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

  // Busca por sobrenome contido na string (ex.: "44 L. HAMILTON" -> lewis-hamilton)
  for (const driver of drivers) {
    const surname = normalizeTextToken(driver.name.split(' ').slice(-1)[0]);
    if (surname.length >= 4 && token.split(' ').includes(surname)) {
      return driver.id;
    }
  }

  return null;
}

/**
 * Combina os resultados extraídos de 1 ou 2 imagens da mesma sessão,
 * eliminando duplicações por sobreposição de captura (ex.: 5. Hamilton presente no fim da Foto 1 e início da Foto 2)
 * e sinalizando conflitos ou nomes ilegíveis para revisão manual na tela de conferência.
 */
export function mergeVisionExtractions(imagePayloads, drivers = DRIVERS_2025) {
  if (!Array.isArray(imagePayloads) || imagePayloads.length === 0 || imagePayloads.length > MAX_VISION_IMAGES) {
    throw new Error(`Envie entre 1 e ${MAX_VISION_IMAGES} extrações de imagem para combinação.`);
  }

  const byDriverId = new Map();
  const byPosition = new Map();
  const issues = [];

  imagePayloads.forEach((payload, imageIndex) => {
    const sourceImage = imageIndex + 1;
    const rows = Array.isArray(payload?.rows) ? payload.rows : [];

    rows.forEach((rawRow, rowIndex) => {
      const driverId = rawRow.driverId || resolveDriverIdFromText(rawRow.driverName || rawRow.rawText, drivers);
      const position = Number(rawRow.position);
      const rawStatus = String(rawRow.status || 'FINISHED').toUpperCase();
      const status = RACE_STATUSES.includes(rawStatus) ? rawStatus : 'FINISHED';
      const fastestLap = Boolean(rawRow.fastestLap);

      if (!Number.isInteger(position) || position < 1 || position > GRID_SIZE) {
        issues.push({
          type: 'INVALID_POSITION',
          sourceImage,
          rowIndex,
          rawRow,
          message: `Posição inválida ou ilegível na imagem ${sourceImage}.`
        });
        return;
      }

      if (!driverId) {
        issues.push({
          type: 'UNREADABLE_DRIVER',
          sourceImage,
          position,
          rawText: rawRow.driverName || rawRow.rawText || '',
          message: `Piloto não identificado na ${position}ª posição (Imagem ${sourceImage}).`
        });
        return;
      }

      const existingDriver = byDriverId.get(driverId);
      if (existingDriver) {
        // Caso clássico de sobreposição entre Foto 1 e Foto 2 (ex.: 5. Hamilton nas duas fotos): deduplica silenciosamente!
        if (existingDriver.position === position && existingDriver.status === status) {
          existingDriver.fastestLap = existingDriver.fastestLap || fastestLap;
          existingDriver.deduplicatedFromImages = Array.from(
            new Set([...existingDriver.deduplicatedFromImages, sourceImage])
          );
          return;
        }
        // Conflito real: o mesmo piloto apareceu em posições ou status diferentes entre as duas fotos
        issues.push({
          type: 'DRIVER_CONFLICT',
          driverId,
          positions: [existingDriver.position, position],
          sourceImages: [...existingDriver.deduplicatedFromImages, sourceImage],
          message: `Conflito para ${driverId}: apareceu em ${existingDriver.position}º e ${position}º.`
        });
        return;
      }

      const occupantDriverId = byPosition.get(position);
      if (occupantDriverId && occupantDriverId !== driverId) {
        issues.push({
          type: 'POSITION_CONFLICT',
          position,
          drivers: [occupantDriverId, driverId],
          sourceImage,
          message: `Conflito na ${position}ª posição entre ${occupantDriverId} e ${driverId}.`
        });
        return;
      }

      const normalizedEntry = {
        driverId,
        position,
        status,
        fastestLap,
        confidence: typeof rawRow.confidence === 'number' ? rawRow.confidence : 1,
        deduplicatedFromImages: [sourceImage]
      };

      byDriverId.set(driverId, normalizedEntry);
      byPosition.set(position, driverId);
    });
  });

  const mergedRows = Array.from(byDriverId.values()).sort((a, b) => a.position - b.position);
  const fastestLapDrivers = mergedRows.filter((r) => r.fastestLap).map((r) => r.driverId);
  if (fastestLapDrivers.length > 1) {
    issues.push({
      type: 'MULTIPLE_FASTEST_LAPS',
      drivers: fastestLapDrivers,
      message: 'Mais de um piloto foi marcado com volta mais rápida; revise na conferência.'
    });
  }

  return {
    rows: mergedRows,
    issues,
    requiresHumanReview: issues.length > 0 || mergedRows.length < GRID_SIZE,
    completeGrid: mergedRows.length === GRID_SIZE && issues.length === 0
  };
}

export function validateVisionUploadDescriptor(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload de preparação de envio inválido.');
  }
  const { roundId, captureScope, images } = payload;
  if (!roundId || typeof roundId !== 'string') {
    throw new Error('Selecione uma etapa válida do calendário.');
  }
  if (!VISION_CAPTURE_SCOPES.some((s) => s.id === captureScope)) {
    throw new Error('Selecione o tipo de sessão (Classificação, Corrida ou Fluxo Unificado).');
  }
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_VISION_IMAGES) {
    throw new Error(`Selecione 1 ou ${MAX_VISION_IMAGES} imagens antes de continuar.`);
  }
  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    if (!img || typeof img !== 'object') {
      throw new Error(`Metadados inválidos na imagem ${i + 1}.`);
    }
    if (img.mimeType && !ACCEPTED_IMAGE_MIMES.includes(img.mimeType)) {
      throw new Error(`Formato não suportado na imagem ${i + 1} (${img.mimeType}).`);
    }
    if (typeof img.sizeBytes !== 'number' || img.sizeBytes <= 0 || img.sizeBytes > MAX_IMAGE_BYTES) {
      throw new Error(`Tamanho inválido na imagem ${i + 1} (máximo de 10 MB por foto).`);
    }
  }
  return true;
}
