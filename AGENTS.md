# F1 25 Campeonato — Diretrizes de Desenvolvimento

- A lógica de pontuação, critérios oficiais de desempate da F1 e cálculo de estatísticas individuais reside exclusivamente em `shared/scoring.mjs`. Nunca duplique cálculos de pontos ou contadores armazenados.
- O grid de 10 equipes e 20 pilotos de 2025 reside exclusivamente em `shared/grid-2025.mjs`.
- O banco SQLite no Durable Object (`server/src/hub.mjs` e `server/src/schema.mjs`) é a única fonte oficial de verdade. Nunca utilize `localStorage` para persistir resultados oficiais.
- Fotografias enviadas para leitura por IA nunca devem ser salvas no SQLite ou em storage permanente: o processamento com Gemini Vision (Etapa 2) ocorre apenas em memória com descarte imediato após extração do JSON.
- Preserve a identidade Android `com.lucascunha.f125.campeonato` e a origem `https://localhost` em todas as atualizações de APK.
