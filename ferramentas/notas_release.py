import json
from pathlib import Path
import sys

name, code = sys.argv[1:3]
identity = json.loads(Path('android-identity.json').read_text())
print(f'''F1 25 Campeonato v{name} — versionCode {code}

APK Android (Capacitor) otimizado para celulares e tablets (Android 7.0+).
Toque no arquivo .apk abaixo para baixar e instalar ou atualizar sobre a versão anterior.

applicationId: `{identity['applicationId']}`
Certificado SHA-256: `{identity['certificateSha256']}`

Conecte o aplicativo ao endpoint do Cloudflare Worker da liga em **Pilotos & Liga** para sincronização em tempo real (SQLite Durable Object + WebSockets).
''')
