# F1 25 Campeonato — Empacotamento e Assinatura Android

O aplicativo Android utiliza **Capacitor 8.6.0**, servindo o pacote web compilado (`dist/`) sob a origem local fixa `https://localhost` e conectando-se automaticamente via HTTPS/WSS à API de produção (`https://f1.lucas260802.workers.dev` e `wss://f1.lucas260802.workers.dev/v1/ws`).

## Identidade Isolada do Aplicativo

- **Nome**: `F1 25 Campeonato`
- **applicationId / namespace**: `com.lucascunha.f125.campeonato`
- **Origem WebView**: `https://localhost`
- **API padrão no APK**: `https://f1.lucas260802.workers.dev` (WebSocket: `wss://f1.lucas260802.workers.dev/v1/ws`)
- **Permissões declaradas**: `INTERNET`, `ACCESS_NETWORK_STATE`, `CAMERA` (hardware opcional), `READ_MEDIA_IMAGES` e `READ_EXTERNAL_STORAGE` (Android <= 12)
- **SDK**: `minSdkVersion 24` (Android 7.0+) · `compileSdkVersion 36` · `targetSdkVersion 36`
- **Orientação**: Responsiva (celulares em retrato/paisagem e tablets Android)

## Modos do Workflow GitHub Actions (`.github/workflows/android-apk.yml`)

1. **APK Release Assinado (com os 4 Secrets configurados)**: gera `f1-25-campeonato.apk`, valida a assinatura v2 e publica automaticamente como **GitHub Release** (permitindo instalar atualizações por cima sem desinstalar).
2. **Fallback APK de Testes (sem os Secrets da keystore)**: gera `f1-25-campeonato-debug.apk` e disponibiliza o download direto na aba **Artifacts** do GitHub Actions, com aviso claro no resumo da execução.

## Configuração da Chave Persistente (GitHub Actions)

Para gerar APKs Release assinados com atualizações contínuas, crie um keystore exclusivo para o **F1 25 Campeonato** fora do repositório Git (nunca versione `.p12` ou senhas):

```bash
mkdir -p ~/.f125-signing-private && chmod 700 ~/.f125-signing-private
keytool -genkeypair -storetype PKCS12 \
  -keystore ~/.f125-signing-private/f125-keystore.p12 \
  -alias f125campeonato -keyalg RSA -keysize 2048 -validity 10000
```

Salve `store.password`, `key.password` e `alias.txt` nessa pasta privada, opcionalmente atualize o `certificateSha256` público em `android-identity.json` e envie os 4 Secrets ao repositório `LucasCunh4/F1`:

```bash
bash ferramentas/configurar_secrets.sh ~/.f125-signing-private LucasCunh4/F1
```

Os 4 Secrets esperados pelo workflow `.github/workflows/android-apk.yml` são:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_PASSWORD`
- `ANDROID_KEY_ALIAS`
