import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { initializeDatabase } from '../src/schema.mjs';
import { DRIVERS_2025 } from '../../shared/grid-2025.mjs';

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../src/hub.mjs', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
  plugins: [{
    name: 'stub-cf-workers',
    setup(b) {
      b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf-stub', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
        loader: 'js'
      }));
    }
  }]
});
const { ChampionshipHub } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

function createSqliteHubHarness() {
  const db = new DatabaseSync(':memory:');
  const sqlAdapter = {
    exec(query, ...params) {
      if (params.length === 0) {
        // Multi-statement DDL ou query simples sem parâmetros
        const trimmed = query.trim();
        if (/^SELECT\b/i.test(trimmed)) {
          const stmt = db.prepare(trimmed);
          const rows = stmt.all();
          return { toArray: () => rows };
        }
        db.exec(query);
        return { toArray: () => [] };
      }
      const stmt = db.prepare(query);
      if (/^SELECT\b/i.test(query.trim())) {
        const rows = stmt.all(...params);
        return { toArray: () => rows };
      }
      stmt.run(...params);
      return { toArray: () => [] };
    }
  };

  const broadcasts = [];
  const transactionSync = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  initializeDatabase(sqlAdapter, transactionSync);

  // Instancia hub mockando ctx do Durable Object com SQLite real
  const hub = Object.create(ChampionshipHub.prototype);
  hub.sql = sqlAdapter;
  hub.env = {};
  hub.ctx = {
    storage: { sql: sqlAdapter, transactionSync },
    getWebSockets: () => []
  };
  hub.broadcast = (state, event) => {
    broadcasts.push({ version: state?.version, event });
  };

  return { hub, broadcasts };
}

test('ChampionshipHub SQLite: campeonato isolado por código, 27 pistas, ações livres sem PIN, pódio e construtores', () => {
  const { hub, broadcasts } = createSqliteHubHarness();

  // Inicializa novo campeonato isolado com código curto, 2 pistas (1 invertida) e criador
  const created = hub.initializeNewChampionship({
    code: 'F125BR',
    name: 'Liga dos Amigos',
    season: 2025,
    circuitIds: ['australia-melbourne', 'austria-spielberg-reverse'],
    creator: { driverId: 'gabriel-bortoleto', photoName: 'LucasF1_25' }
  });
  assert.equal(created.collision, false);
  assert.equal(created.code, 'F125BR');

  // Colisão impedida no mesmo DO
  assert.equal(
    hub.initializeNewChampionship({ code: 'F125BR', circuitIds: ['italy-monza'] }).collision,
    true
  );

  let snap = created.state;
  assert.equal(snap.code, 'F125BR');
  assert.equal(snap.teams.length, 10);
  assert.equal(snap.drivers.length, 20);
  assert.equal(snap.circuits.length, 27);
  assert.equal(snap.circuits.filter((c) => c.isInverted).length, 3);
  assert.equal(snap.rounds.length, 2);
  assert.equal(snap.rounds[0].status, 'NEXT');
  assert.equal(snap.participants.length, 1);
  assert.equal(snap.participants[0].photoName, 'LucasF1_25');

  // Entrar segundo jogador humano sem PIN
  hub.executeCommand({
    id: 'req-p2',
    type: 'upsert-participant',
    data: { photoName: 'Matheus_44', driverId: 'lewis-hamilton' }
  });

  // Impedir dois participantes no mesmo piloto
  assert.throws(() => {
    hub.executeCommand({
      id: 'req-p-dup',
      type: 'upsert-participant',
      data: { photoName: 'Outro', driverId: 'gabriel-bortoleto' }
    });
  }, /ocupado por outro jogador/);

  // Reordenar pista invertida para Etapa 1 (livre sem PIN)
  hub.executeCommand({
    id: 'req-reorder',
    type: 'reorder-rounds',
    data: { orderedRoundIds: [snap.rounds[1].id, snap.rounds[0].id] }
  });

  snap = hub.buildSnapshot();
  assert.equal(snap.rounds[0].circuitId, 'austria-spielberg-reverse');
  assert.equal(snap.rounds[0].circuit.isInverted, true);
  assert.equal(snap.rounds[0].roundNumber, 1);
  assert.equal(snap.rounds[0].status, 'NEXT');

  // Registrar resultado completo da Etapa 1 (Bortoleto/LucasF1_25 P1 + VR = 26 pts; Hamilton/Matheus_44 P2 = 18 pts)
  const orderedIds = [
    'gabriel-bortoleto',
    'lewis-hamilton',
    ...DRIVERS_2025.map((d) => d.id).filter((id) => id !== 'gabriel-bortoleto' && id !== 'lewis-hamilton')
  ];
  const positions = orderedIds.map((driverId, index) => ({
    driverId,
    qualifyingPosition: index + 1,
    finishPosition: index + 1,
    status: index === 19 ? 'DNF' : 'FINISHED',
    fastestLap: driverId === 'gabriel-bortoleto',
    fastestLapTime: driverId === 'gabriel-bortoleto' ? '1:07.845' : null,
    bestLapTime:
      driverId === 'gabriel-bortoleto'
        ? '1:07.845'
        : driverId === 'lewis-hamilton'
          ? '1:08.500'
          : driverId === 'oscar-piastri'
            ? '1:09.000'
            : null
  }));

  hub.executeCommand({
    id: 'req-save-res1',
    type: 'save-round-result',
    actorName: 'LucasF1_25',
    data: {
      roundId: snap.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });

  // Idempotência: repetir mesmo requestId não duplica nem lança erro
  const dupAck = hub.executeCommand({
    id: 'req-save-res1',
    type: 'save-round-result',
    data: {
      roundId: snap.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });
  assert.equal(dupAck.duplicate, true);

  snap = hub.buildSnapshot();
  assert.equal(snap.rounds[0].status, 'COMPLETED');
  assert.equal(snap.rounds[0].result.submittedBy, 'LucasF1_25');
  assert.equal(snap.rounds[0].result.podium.length, 3);
  assert.equal(snap.rounds[0].result.podium[0].displayName, 'LucasF1_25');
  assert.equal(snap.rounds[0].result.podium[0].flag, '🇧🇷');
  assert.equal(snap.rounds[0].result.fastestLapDriver?.fastestLapTime, '1:07.845');
  assert.equal(snap.rounds[1].status, 'NEXT');
  assert.equal(snap.standings[0].driverId, 'gabriel-bortoleto');
  assert.equal(snap.standings[0].displayName, 'LucasF1_25');
  assert.equal(snap.standings[0].flag, '🇧🇷');
  assert.equal(snap.standings[0].totalPoints, 26);
  assert.equal(snap.standings[1].driverId, 'lewis-hamilton');
  assert.equal(snap.standings[1].flag, '🇧🇷');
  assert.equal(snap.standings[1].totalPoints, 18);
  assert.equal(snap.constructorStandings.length, 10);
  assert.equal(snap.constructorStandings[0].totalPoints >= 26, true);
  assert.equal(snap.participantProfiles.length, 2);
  const lucasProfile = snap.participantProfiles.find((p) => p.driver.id === 'gabriel-bortoleto');
  assert.equal(lucasProfile.overall.fastestLaps, 1);
  assert.equal(lucasProfile.overall.fastestLapRecords[0].fastestLapTime, '1:07.845');
  assert.equal(lucasProfile.overall.personalBestLapRecords[0].bestLapTime, '1:07.845');
  assert.equal(lucasProfile.overall.personalBestLapRecords[0].isRaceFastestLap, true);
  const matheusProfile = snap.participantProfiles.find((p) => p.driver.id === 'lewis-hamilton');
  assert.equal(matheusProfile.overall.fastestLaps, 0);
  assert.equal(matheusProfile.overall.personalBestLapRecords[0].bestLapTime, '1:08.500');
  assert.equal(matheusProfile.overall.personalBestLapRecords[0].isRaceFastestLap, false);
  const botPosition = snap.rounds[0].result.positions.find((p) => p.driverId === 'oscar-piastri');
  assert.equal(botPosition.bestLapTime, null);

  // Campeonato com Volta Mais Rápida desativada NÃO soma +1 pt, persiste tempo e ignora VR de bot nas estatísticas humanas
  const noFlHarness = createSqliteHubHarness();
  const createdNoFl = noFlHarness.hub.initializeNewChampionship({
    code: 'NOFL25',
    name: 'Liga Sem VR',
    season: 2025,
    fastestLapPointEnabled: false,
    circuitIds: ['italy-monza'],
    creator: { driverId: 'lewis-hamilton', photoName: 'Matheus_44' }
  });
  assert.equal(createdNoFl.state.activeChampionship.fastestLapPointEnabled, false);
  noFlHarness.hub.executeCommand({
    id: 'req-nofl-res1',
    type: 'save-round-result',
    data: {
      roundId: createdNoFl.state.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });
  const noFlSnap = noFlHarness.hub.buildSnapshot();
  assert.equal(noFlSnap.standings[0].totalPoints, 25);
  assert.equal(noFlSnap.rounds[0].result.fastestLapDriver?.fastestLapTime, '1:07.845');
  assert.equal(noFlSnap.participantProfiles.length, 1);
  assert.equal(noFlSnap.participantProfiles[0].overall.fastestLaps, 0);
  assert.equal(noFlSnap.participantProfiles[0].overall.fastestLapRecords.length, 0);
  assert.equal(noFlSnap.participantProfiles[0].overall.personalBestLapRecords[0].bestLapTime, '1:08.500');
  assert.equal(noFlSnap.participantProfiles[0].overall.personalBestLapRecords[0].isRaceFastestLap, false);

  // Preparação do contrato de visão computacional (sem persistir imagens e com roundId opcional)
  const visionPrep = hub.executeCommand({
    id: 'req-vision-1',
    type: 'prepare-vision-upload',
    data: {
      captureScope: 'RACE',
      images: [
        { name: 'top10.jpg', mimeType: 'image/jpeg', sizeBytes: 420000, width: 1920, height: 1080 },
        { name: 'bot10.jpg', mimeType: 'image/jpeg', sizeBytes: 410000, width: 1920, height: 1080 }
      ]
    }
  });
  assert.equal(visionPrep.extra.imagesDiscardedImmediately, true);
  assert.equal(visionPrep.extra.persistedInDatabase, false);
  assert.ok(broadcasts.length >= 3);
});

test('Gemini Vision: payload mínimo sem thinkingConfig/responseSchema, retry 503 e descoberta automática em falha total', async () => {
  const {
    DEFAULT_GEMINI_MODEL,
    FALLBACK_FLASH_MODELS,
    processResultImagesWithGemini,
    sanitizePureBase64,
    normalizeImageMimeType,
    buildGenerationConfigForModel,
    clearGeminiVisionRuntimeCaches
  } = await import('../src/gemini-vision.mjs');
  const { formatError } = await import('../src/protocol.mjs');

  clearGeminiVisionRuntimeCaches();

  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.deepEqual(FALLBACK_FLASH_MODELS, [
    'gemini-3.5-flash-lite',
    'gemini-flash-latest',
    'gemini-flash-lite-latest'
  ]);

  assert.equal(
    sanitizePureBase64('  data:image/jpeg;base64, QUJD\r\nREVG  '),
    'QUJDREVG'
  );
  assert.equal(normalizeImageMimeType('image/jpg'), 'image/jpeg');
  assert.equal(normalizeImageMimeType('image/png'), 'image/png');
  assert.equal(normalizeImageMimeType('image/webp'), 'image/webp');
  assert.equal(normalizeImageMimeType('application/octet-stream'), 'image/jpeg');

  assert.deepEqual(buildGenerationConfigForModel(), {
    responseMimeType: 'application/json',
    temperature: 0.1
  });

  await assert.rejects(
    () => processResultImagesWithGemini({ env: { GEMINI_API_KEY: '   ' }, captureScope: 'RACE', images: [] }),
    (err) => err.code === 'GEMINI_KEY_MISSING'
  );

  const sampleJsonText = JSON.stringify({
    detected_session_type: 'RACE',
    detected_round_id: 'rnd-2',
    detected_track_name: 'Áustria Invertida',
    fastest_lap_driver_id: 'gabriel-bortoleto',
    fastest_lap_time: '1:06.912',
    general_notes: 'Reflexo leve',
    images: [
      {
        image_index: 1,
        is_readable: true,
        entries: [
          { position: 1, driver_id: 'gabriel-bortoleto', raw_driver_text: 'Lucas', status: 'FINISHED', fastest_lap: true, best_lap_time: '1:06.912', confidence: 0.96 },
          { position: 2, driver_id: 'lewis-hamilton', raw_driver_text: 'L. HAMILTON', status: 'FINISHED', fastest_lap: false, best_lap_time: '1:07.400', confidence: 0.95 }
        ]
      },
      {
        image_index: 2,
        is_readable: true,
        entries: [
          { position: 2, driver_id: 'lewis-hamilton', raw_driver_text: 'L. HAMILTON', status: 'FINISHED', fastest_lap: false, best_lap_time: '1:07.400', confidence: 0.93 },
          { position: 4, driver_id: '', raw_driver_text: 'BORRADO_TV', status: 'DNF', fastest_lap: false, best_lap_time: '', confidence: 0.4, notes: 'Nome borrado' }
        ]
      }
    ]
  });

  const sampleMarkdownFencedResponse = {
    candidates: [{
      finishReason: 'STOP',
      content: {
        parts: [{ text: '```json\n' + sampleJsonText + '\n```' }]
      }
    }]
  };

  const originalFetch = globalThis.fetch;
  try {
    // 1) Payload estritamente limpo + retry automático após HTTP 503 no mesmo modelo + limpeza de ```json```
    let primaryCalls = 0;
    let capturedPrompt = '';
    globalThis.fetch = async (url, init) => {
      assert.equal(init.headers['x-goog-api-key'], 'test-secret-key');
      const urlStr = String(url);
      assert.ok(urlStr.includes('gemini-3.5-flash-lite:generateContent'));
      const parsedReq = JSON.parse(init.body);
      assert.deepEqual(Object.keys(parsedReq).sort(), ['contents', 'generationConfig']);
      assert.deepEqual(parsedReq.generationConfig, {
        responseMimeType: 'application/json',
        temperature: 0.1
      });
      capturedPrompt = parsedReq.contents[0].parts[0].text;
      const inlinePart = parsedReq.contents[0].parts[2].inlineData;
      assert.equal(inlinePart.mimeType, 'image/jpeg');
      assert.equal(inlinePart.data.includes('data:'), false);
      assert.equal(/\s/.test(inlinePart.data), false);

      primaryCalls += 1;
      if (primaryCalls === 1) {
        return new Response(
          JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand.' } }),
          { status: 503 }
        );
      }
      return new Response(JSON.stringify(sampleMarkdownFencedResponse), { status: 200 });
    };

    const images = [
      { name: 'img1.jpg', mimeType: 'image/jpg', sizeBytes: 120, width: 1280, height: 720, base64Data: 'data:image/jpeg;base64,\n' + 'QUJD'.repeat(40) },
      { name: 'img2.jpg', mimeType: 'image/jpeg', sizeBytes: 120, width: 1280, height: 720, base64Data: 'QUJD'.repeat(40) + '\r\n' }
    ];

    const out = await processResultImagesWithGemini({
      env: { GEMINI_API_KEY: '  test-secret-key\n' },
      captureScope: 'RACE',
      rounds: [
        { id: 'rnd-1', roundNumber: 1, shortName: 'Áustria', isInverted: false, isOpen: true, aliases: ['Austria', 'Red Bull Ring'] },
        { id: 'rnd-2', roundNumber: 2, shortName: 'Áustria Invertida', isInverted: true, isOpen: true, aliases: ['Austria Reverse', 'Áustria Invertida'] }
      ],
      participants: [{ name: 'Lucas', driverId: 'gabriel-bortoleto' }],
      fastestLapPointEnabled: true,
      images,
      perAttemptTimeoutMs: 500,
      totalBudgetMs: 10000,
      transientRetryDelayMs: 5
    });

    assert.equal(primaryCalls, 2);
    assert.equal(out.model, 'gemini-3.5-flash-lite');
    assert.equal(capturedPrompt.includes('Gabriel Bortoleto'), false);
    assert.equal(capturedPrompt.includes('Lucas'), true);
    assert.equal(capturedPrompt.includes('FORMATO JSON OBRIGATÓRIO'), true);
    assert.equal(out.detectedRoundId, 'rnd-2');
    assert.equal(out.detectedTrackName, 'Áustria Invertida');
    assert.equal(out.fastestLapDriverId, 'gabriel-bortoleto');
    assert.equal(out.fastestLapTime, '1:06.912');
    assert.equal(images[0].base64Data, '');
    assert.equal(images[1].base64Data, '');
    assert.equal(out.conferenceGrid.length, 20);
    assert.equal(out.conferenceGrid[0].driverId, 'gabriel-bortoleto');
    assert.equal(out.conferenceGrid[0].bestLapTime, '1:06.912');
    assert.equal(out.conferenceGrid[1].driverId, 'lewis-hamilton');
    assert.equal(out.conferenceGrid[1].bestLapTime, null);
    assert.equal(out.conferenceGrid[1].deduplicated, true);

    // 2) Descoberta automática quando lista fixa falha por completo (400 / 503) + cache em memória
    clearGeminiVisionRuntimeCaches();
    let discoveryCalls = 0;
    const calledModels = [];
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1beta/models?key=test-secret-key')) {
        discoveryCalls += 1;
        return new Response(JSON.stringify({
          models: [
            { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4.0-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4.0-flash-tts', supportedGenerationMethods: ['generateContent'] }
          ]
        }), { status: 200 });
      }
      if (urlStr.includes('gemini-4.0-flash-lite:generateContent')) {
        calledModels.push('gemini-4.0-flash-lite');
        return new Response(JSON.stringify(sampleMarkdownFencedResponse), { status: 200 });
      }
      const m = urlStr.match(/\/models\/([^:]+):generateContent/);
      if (m) calledModels.push(decodeURIComponent(m[1]));
      if (urlStr.includes('gemini-flash-latest:generateContent')) {
        return new Response(
          JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'high demand' } }),
          { status: 503 }
        );
      }
      return new Response(
        JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.' } }),
        { status: 400 }
      );
    };

    const discoveredOut = await processResultImagesWithGemini({
      env: { GEMINI_API_KEY: 'test-secret-key' },
      captureScope: 'RACE',
      images: [{ name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, base64Data: 'QUJD'.repeat(40) }],
      transientRetryDelayMs: 5
    });
    assert.equal(discoveryCalls, 1);
    assert.equal(discoveredOut.model, 'gemini-4.0-flash-lite');
    assert.deepEqual(calledModels, [
      'gemini-3.5-flash-lite',
      'gemini-flash-latest',
      'gemini-flash-latest', // 1 retry no HTTP 503
      'gemini-flash-lite-latest',
      'gemini-4.0-flash-lite'
    ]);

    // Segunda chamada usa cache em memória sem refazer GET /v1beta/models
    await processResultImagesWithGemini({
      env: { GEMINI_API_KEY: 'test-secret-key' },
      captureScope: 'RACE',
      images: [{ name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, base64Data: 'QUJD'.repeat(40) }],
      transientRetryDelayMs: 5
    });
    assert.equal(discoveryCalls, 1);

    // 3) Diagnóstico completo de HTTP 400 (incluindo details) quando todos falham
    clearGeminiVisionRuntimeCaches();
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1beta/models?')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }
      if (urlStr.includes('gemini-3.5-flash-lite:generateContent')) {
        return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota 3.5' } }), { status: 429 });
      }
      if (urlStr.includes('gemini-flash-latest:generateContent')) {
        return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'overloaded' } }), { status: 503 });
      }
      return new Response(JSON.stringify({
        error: {
          status: 'INVALID_ARGUMENT',
          message: 'bad image',
          details: [{ reason: 'IMAGE_DECODE_FAILED' }]
        }
      }), { status: 400 });
    };

    await assert.rejects(
      () => processResultImagesWithGemini({
        env: { GEMINI_API_KEY: 'test-secret-key' },
        captureScope: 'RACE',
        images: [{ name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, base64Data: 'QUJD'.repeat(40) }],
        transientRetryDelayMs: 5
      }),
      (err) => {
        const formatted = formatError(err);
        assert.ok(formatted.upstreamMessage.includes('gemini-3.5-flash-lite: HTTP 429'));
        assert.ok(formatted.upstreamMessage.includes('gemini-flash-latest: HTTP 503'));
        assert.ok(formatted.upstreamMessage.includes('gemini-flash-lite-latest: HTTP 400'));
        assert.ok(formatted.upstreamMessage.includes('IMAGE_DECODE_FAILED'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearGeminiVisionRuntimeCaches();
  }
});
