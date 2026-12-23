"""Verifica assinatura v2, identidade isolada e integridade do pacote web no APK do F1 25 Campeonato."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--allow-debug', action='store_true', help='Permite verificação de APK debug de fallback.')
parser.add_argument('apk', type=Path)
args = parser.parse_args()

root = Path(__file__).resolve().parent.parent
apk = args.apk.resolve()
identity = json.loads((root / 'android-identity.json').read_text())
sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or '')
tools = sdk / 'build-tools/36.0.0'
if not (tools / 'apksigner').is_file():
    raise SystemExit('Configure ANDROID_HOME e instale build-tools;36.0.0.')

result = subprocess.check_output([str(tools / 'apksigner'), 'verify', '--verbose', '--print-certs', str(apk)], text=True)
match = re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)', result)
assert match, 'Digest SHA-256 do certificado não encontrado no APK'
expected_cert = identity.get('certificateSha256', '')
if not args.allow_debug and expected_cert and expected_cert != 'CONFIGURE_WITH_F125_PERSISTENT_KEYSTORE':
    assert match[1].lower() == expected_cert.lower(), 'Certificado diferente da assinatura registrada em android-identity.json'
assert identity['applicationId'] == 'com.lucascunha.f125.campeonato', 'applicationId inválido'
assert 'Verified using v2 scheme (APK Signature Scheme v2): true' in result, 'Assinatura APK v2 ausente'

aapt = tools / 'aapt'
metadata = subprocess.check_output([str(aapt), 'dump', 'badging', str(apk)], text=True)
package = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", metadata)
assert package and package[1] == identity['applicationId'], 'applicationId divergente no APK'
assert int(package[2]) >= identity['firstVersionCode'], 'versionCode abaixo do piso inicial'
assert "application-label:'F1 25 Campeonato'" in metadata, 'Rótulo do aplicativo incorreto'
assert "sdkVersion:'24'" in metadata and "targetSdkVersion:'36'" in metadata
if not args.allow_debug:
    assert 'application-debuggable' not in metadata, 'Somente APK release assinado deve ser distribuído'

with zipfile.ZipFile(apk) as archive:
    prefix = 'assets/public/'
    for name in ['index.html', 'app.bundle.js', 'android-compat.js', 'styles/index.css']:
        assert archive.read(prefix + name) == (root / 'dist' / name).read_bytes(), f'Arquivo divergente no APK: {name}'
    bundle_text = archive.read(prefix + 'app.bundle.js').decode('utf-8', errors='ignore')
    assert 'https://f1.lucas260802.workers.dev' in bundle_text, 'URL de produção do Worker ausente no bundle do APK'
    config = json.loads(archive.read('assets/capacitor.config.json'))
    assert config['appId'] == 'com.lucascunha.f125.campeonato'
    assert config['server']['hostname'] == 'localhost' and config['server']['androidScheme'] == 'https'

info = {
    'appName': identity['appName'],
    'buildMode': 'debug-fallback' if args.allow_debug else 'signed-release',
    'file': apk.name,
    'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
    'applicationId': package[1],
    'versionCode': int(package[2]),
    'versionName': package[3],
    'certificateSha256': match[1].lower(),
    'origin': identity['origin'],
    'productionApiUrl': 'https://f1.lucas260802.workers.dev',
}
apk.with_suffix('.json').write_text(json.dumps(info, indent=2) + '\n')
print(json.dumps(info, indent=2))
print(f"OK: APK F1 25 Campeonato ({info['buildMode']}) verificado com sucesso.")
