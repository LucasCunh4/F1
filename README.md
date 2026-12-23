# F1 25 Campeonato

Plataforma de gerenciamento e telemetria para campeonatos particulares do jogo **F1 25**, estruturada no formato oficial **Classificação (Qualifying) + Corrida Principal** (sem corridas Sprint), com atualização em tempo real entre celulares, tablets Android e navegadores web.

## Arquitetura Técnica

- **Frontend (`web/`)**: HTML5 semântico + CSS3 responsivo mobile-first + módulos ES empacotados via `esbuild` para `dist/`.
- ** Domínio Compartilhado (`shared/`)**:
  - `grid-2025.mjs`: Cadastro estruturado das 10 equipes e 20 pilotos da temporada 2025 (incluindo Franco Colapinto titular na Alpine e Gabriel Bortoleto na Kick Sauber).
  - `circuits.mjs`: Catálogo dos 24 circuitos do F1 25 para montagem livre do calendário.
  - `scoring.mjs`: Módulo central único de pontuação (25–18–15–12–10–8–6–4–2–1), status (`FINISHED`, `DNF`, `DSQ`, `DNS`), ponto extra de volta mais rápida (Top 10 `FINISHED`, mantendo registro estatístico fora do Top 10 e invalidando em `DSQ`), critérios oficiais de desempate FIA (pontos → 1ºs → 2ºs ... → 20ºs) e estatísticas individuais derivadas dinamicamente.
  - `vision-contract.mjs`: Contratos de captura de até 2 fotos por etapa, normalização de nomes de pilotos e algoritmo de deduplicação preparados para integração com **Gemini Vision** na Etapa 2 (sem persistência de imagens em banco).
- **Backend (`server/`)**: **Cloudflare Workers** + **Durable Objects com SQLite** (`ChampionshipHub`) + **WebSockets (Hibernation API)** para sincronização em tempo real.
- **Android (`android/` & `capacitor.config.json`)**: Contêiner **Capacitor 8.6.0** (`com.lucascunha.f125.campeonato`) e workflow **GitHub Actions** (`.github/workflows/android-apk.yml`).

## Comandos Principais

```bash
# 1. Compilar pacote web para dist/
npm run build

# 2. Sincronizar pacote web com o projeto Android Capacitor
npm run sync:android

# 3. Executar validações do motor de pontuação, desempate e deduplicação
npm run test:core

# 4. Validar bundle e configuração do Cloudflare Worker + Durable Object
npm --prefix server run check

# 5. Iniciar ambiente local completo (Frontend + Worker + SQLite Durable Object + WebSocket)
npm run build && npm --prefix server run dev
```
