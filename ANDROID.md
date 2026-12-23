# F1 25 Campeonato — Empacotamento e Assinatura Android

O aplicativo Android utiliza **Capacitor 8.6.0**, servindo o pacote web compilado (`dist/`) sob a origem local fixa `https://localhost` e conectando-se via HTTPS/WSS ao Cloudflare Worker do campeonato.

## Identidade Isolada do Aplicativo

- **Nome**: `F1 25 Campeonato`
- **applicationId / namespace**: `com.lucascunha.f125.campeonato`
- **Origem WebView**: `https://localhost`
- **SDK**: `minSdkVersion 24` (Android 7.0+) · `compileSdkVersion 36` · `targetSdkVersion 36`
- **Orientação**: Responsiva (celulares em retrato/paisagem e tablets Android)

## Configuração da Chave Persistente (GitHub Actions)

Para permitir atualizações contínuas do APK (`Atualizar` por cima sem desinstalar), gere um keystore exclusivo para o **F1 25 Campeonato** fora do repositório Git (nunca reutilize nem misture arquivos de outros aplicativos e nunca versione `.p12`/senhas):

```bash
mkdir -p ~/.f125-signing-private && chmod 700 ~/.f125-signing-private
keytool -genkeypair -storetype PKCS12 \
  -keystore ~/.f125-signing-private/f125-keystore.p12 \
  -alias f125campeonato -keyalg RSA -keysize 2048 -validity 10000
```

Salve `store.password`, `key.password` e `alias.txt` nessa pasta privada, atualize o `certificateSha256` público em `android-identity.json` e envie os 4 Secrets ao repositório `LucasCunh4/F1`:

```bash
bash ferramentas/configurar_secrets.sh ~/.f125-signing-private LucasCunh4/F1
```

Os 4 Secrets esperados pelo workflow `.github/workflows/android-apk.yml` são:
- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_PASSWORD`
- `ANDROID_KEY_ALIAS`
