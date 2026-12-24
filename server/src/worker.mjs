import {
  PROTOCOL_VERSION,
  MAX_HTTP_BYTES,
  AppError,
  requireValue,
  isPlainObject,
  normalizeChampionshipCode,
  generateChampionshipCode,
  formatError
} from './protocol.mjs';
import {
  DEFAULT_GEMINI_MODEL,
  sanitizePureBase64,
  processResultImagesWithGemini
} from './gemini-vision.mjs';

export { ChampionshipHub } from './hub.mjs';

function getHubByCode(env, rawCode) {
  const code = normalizeChampionshipCode(rawCode);
  return {
    code,
    hub: env.CHAMPIONSHIP_HUB.getByName(`f125-champ-${code}`)
  };
}

async function readJsonBody(request) {
  requireValue(
    request.headers.get('Content-Type')?.toLowerCase().includes('application/json'),
    'BAD_PAYLOAD',
    400,
    'Content-Type application/json obrigatório.'
  );
  const reader = request.body?.getReader();
  requireValue(reader, 'BAD_PAYLOAD');
  const chunks = [];
  let total = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_HTTP_BYTES) {
      await reader.cancel();
      throw new AppError('MESSAGE_TOO_LARGE', null, 413);
    }
    chunks.push(value);
  }

  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    buffer.set(part, offset);
    offset += part.length;
  }

  try {
    const decoded = new TextDecoder().decode(buffer);
    const parsed = JSON.parse(decoded);
    requireValue(isPlainObject(parsed), 'BAD_PAYLOAD');
    return parsed;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('BAD_PAYLOAD');
  }
}

function applyCors(response, origin) {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Vary', 'Origin');
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  return new Response(response.body, {
    status: response.status,
    headers
  });
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const requestOrigin = new URL(request.url).origin;
  if (origin === requestOrigin) return true;
  const allowedList = String(env.ALLOWED_ORIGINS || 'https://localhost')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return allowedList.includes(origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!isOriginAllowed(request, env)) {
      return Response.json(
        { v: PROTOCOL_VERSION, code: 'ORIGIN_DENIED', message: 'Origem não autorizada.' },
        { status: 403 }
      );
    }

    if (request.method === 'OPTIONS') {
      return applyCors(new Response(null, { status: 204 }), origin);
    }

    const url = new URL(request.url);
    let activeCode = url.searchParams.get('code') || null;

    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        return applyCors(
          Response.json({
            v: PROTOCOL_VERSION,
            app: 'f125-championship',
            status: 'ok',
            multiChampionship: true,
            realtime: 'websocket',
            storage: 'durable-object-sqlite',
            geminiVisionPhase: 'active',
            geminiConfigured: Boolean(String(env.GEMINI_API_KEY || '').trim()),
            geminiModel: String(env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL
          }),
          origin
        );
      }

      // Criar novo campeonato isolado com código curto único de 6 caracteres
      if (url.pathname === '/v1/championships' && request.method === 'POST') {
        const body = await readJsonBody(request);
        let created = null;
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const code = generateChampionshipCode();
          const hub = env.CHAMPIONSHIP_HUB.getByName(`f125-champ-${code}`);
          const res = await hub.createChampionshipHttp({
            code,
            name: body.name || 'Campeonato F1 25',
            season: Number(body.season || 2025),
            fastestLapPointEnabled: body.fastestLapPointEnabled !== false,
            circuitIds: body.circuitIds || [],
            creator: body.creator || null
          });
          if (!res.collision) {
            created = res;
            break;
          }
        }
        requireValue(created, 'INTERNAL_ERROR', 500, 'Não foi possível gerar um código único. Tente novamente.');
        const inviteUrl = `${url.origin}/?code=${created.code}`;
        return applyCors(
          Response.json(
            {
              v: PROTOCOL_VERSION,
              code: created.code,
              inviteUrl,
              creatorParticipantId: created.creatorParticipantId,
              state: created.state
            },
            { status: 201 }
          ),
          origin
        );
      }

      // Consultar campeonato pelo código: GET /v1/championships/:code
      const champMatch = url.pathname.match(/^\/v1\/championships\/([^/]+)$/);
      if (champMatch && request.method === 'GET') {
        const { code, hub } = getHubByCode(env, decodeURIComponent(champMatch[1]));
        activeCode = code;
        const snapshot = await hub.getStateHttp();
        return applyCors(Response.json(snapshot), origin);
      }

      // WebSocket em tempo real isolado por código: GET /v1/ws?code=XXXXXX
      if (url.pathname === '/v1/ws' && request.method === 'GET') {
        const { code, hub } = getHubByCode(env, url.searchParams.get('code'));
        activeCode = code;
        return await hub.fetch(request);
      }

      // Snapshot HTTP por código: GET /v1/state?code=XXXXXX
      if (url.pathname === '/v1/state' && request.method === 'GET') {
        const { code, hub } = getHubByCode(env, url.searchParams.get('code'));
        activeCode = code;
        const championshipId = url.searchParams.get('championshipId') || null;
        const snapshot = await hub.getStateHttp(championshipId);
        return applyCors(Response.json(snapshot), origin);
      }

      // Comandos transacionais por código (sem trava de PIN): POST /v1/command
      if (url.pathname === '/v1/command' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const { code, hub } = getHubByCode(env, url.searchParams.get('code') || body.code);
        activeCode = code;
        const result = await hub.handleHttpAction({
          id: body.id || crypto.randomUUID(),
          type: body.type,
          expectedVersion: Number.isSafeInteger(body.expectedVersion) ? body.expectedVersion : null,
          actorName: typeof body.actorName === 'string' ? body.actorName.slice(0, 60) : null,
          data: body.data || {}
        });
        return applyCors(Response.json({ v: PROTOCOL_VERSION, ...result }), origin);
      }

      // Leitura de fotos por IA no contexto do campeonato específico (com detecção automática de pista): POST /v1/vision/prepare
      if (url.pathname === '/v1/vision/prepare' && request.method === 'POST') {
        if (!String(env.GEMINI_API_KEY || '').trim()) {
          throw new AppError(
            'GEMINI_KEY_MISSING',
            'A variável secreta GEMINI_API_KEY não está configurada no Cloudflare Workers. Configure o secret para habilitar a leitura por IA.',
            503
          );
        }

        const body = await readJsonBody(request);
        const { code, hub } = getHubByCode(env, url.searchParams.get('code') || body.code);
        activeCode = code;

        const lockId = String(body.id || crypto.randomUUID()).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || crypto.randomUUID();
        const transientImages = Array.isArray(body.images)
          ? body.images.map((img, idx) => {
              const base64Data = sanitizePureBase64(img?.base64Data || img?.data || '');
              const approxBytes = Math.ceil((base64Data.length * 3) / 4);
              return {
                name: String(img?.name || `captura-${idx + 1}.jpg`).slice(0, 80),
                mimeType: String(img?.mimeType || 'image/jpeg'),
                sizeBytes: approxBytes,
                width: Number(img?.width || 0),
                height: Number(img?.height || 0),
                base64Data
              };
            })
          : [];
        body.images = null;

        // Consulta apenas metadados/calendário/grid humano/lock no Durable Object (nenhum byte de imagem entra no SQLite)
        const context = await hub.acquireVisionContext({
          lockId,
          championshipId: body.championshipId || null,
          roundId: body.roundId || null
        });

        try {
          const visionResult = await processResultImagesWithGemini({
            env,
            captureScope: 'RACE',
            roundInfo: context.round,
            rounds: context.rounds,
            participants: context.participants,
            fastestLapPointEnabled: context.fastestLapPointEnabled,
            images: transientImages
          });

          return applyCors(
            Response.json({
              v: PROTOCOL_VERSION,
              code: context.code || code,
              roundId: visionResult.detectedRoundId || context.round?.id || null,
              championshipId: context.championshipId,
              vision: visionResult
            }),
            origin
          );
        } finally {
          for (const img of transientImages) {
            img.base64Data = '';
          }
          transientImages.length = 0;
          await hub.releaseVisionLock({
            lockId,
            lockKey: context.lockKey,
            roundId: context.round?.id || null
          }).catch(() => {});
        }
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      throw new AppError('NOT_FOUND', 'Endpoint não encontrado.', 404);
    } catch (error) {
      const status = error instanceof AppError ? error.status : 500;
      const payload = formatError(error);
      console.error('[Worker] Falha na requisição', {
        path: url.pathname,
        method: request.method,
        status,
        code: payload.code,
        model: payload.model || null,
        upstreamStatus: payload.upstreamStatus ?? null,
        upstreamMessage: payload.upstreamMessage || error?.message || null
      });
      if (error instanceof AppError && error.code === 'STALE_STATE' && activeCode) {
        try {
          const { hub } = getHubByCode(env, activeCode);
          payload.state = await hub.getStateHttp();
        } catch {}
      }
      return applyCors(Response.json(payload, { status }), origin);
    }
  }
};
