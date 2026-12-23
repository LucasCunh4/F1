#!/usr/bin/env bash
# Configura os 4 Secrets de assinatura Android no repositório LucasCunh4/F1 via stdin (sem expor valores).
set -euo pipefail
set +x
private_dir="${1:?Uso: bash ferramentas/configurar_secrets.sh /pasta/privada-f125}"
repo="${2:-LucasCunh4/F1}"
for item in f125-keystore.p12 store.password key.password alias.txt; do
  test -s "$private_dir/$item" || { echo "Arquivo necessário ausente: $item" >&2; exit 1; }
done
gh api "repos/$repo/actions/secrets?per_page=100" --jq '.total_count' >/dev/null
base64 < "$private_dir/f125-keystore.p12" | gh secret set ANDROID_KEYSTORE_BASE64 --repo "$repo"
gh secret set ANDROID_KEYSTORE_PASSWORD --repo "$repo" < "$private_dir/store.password"
gh secret set ANDROID_KEY_PASSWORD --repo "$repo" < "$private_dir/key.password"
gh secret set ANDROID_KEY_ALIAS --repo "$repo" < "$private_dir/alias.txt"
echo "Secrets Android configurados com sucesso em $repo."
