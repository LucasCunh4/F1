import json
from pathlib import Path
import sys

name, code = sys.argv[1:3]
identity = json.loads(Path('android-identity.json').read_text())
cert_sha256 = identity.get('certificateSha256', '')
meta_path = Path('artifacts/f1-25-campeonato.json')
if meta_path.is_file():
    meta = json.loads(meta_path.read_text())
    if meta.get('certificateSha256'):
        cert_sha256 = meta['certificateSha256']

print(f'''F1 25 Campeonato v{name} — versionCode {code}

APK Android (Capacitor) otimizado para celulares e tablets (Android 7.0+).
Toque no arquivo `.apk` abaixo para baixar e instalar ou atualizar sobre a versão anterior.

- **applicationId**: `{identity['applicationId']}`
- **Certificado SHA-256**: `{cert_sha256}`
- **Backend padrão**: `https://f1.lucas260802.workers.dev` (HTTPS + WebSocket em tempo real)
''')
