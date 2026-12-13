#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

repo=buropotok/mezfit
secret=MEZFIT_ANDROID_SIGNING
directory="$HOME/.config/mezfit"
bundle="$directory/android-test-signing"
mkdir -p -- "$directory"
work=$(mktemp -d "$directory/.signing-setup.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

secret_exists() {
  gh secret list --app actions --repo "$repo" --json name \
    --jq 'any(.[]; .name == "MEZFIT_ANDROID_SIGNING")'
}

if ! exists=$(secret_exists 2>/dev/null); then
  unset GH_TOKEN GITHUB_TOKEN
  export GH_CONFIG_DIR="$work/gh"
  mkdir -- "$GH_CONFIG_DIR"
  gh auth login --hostname github.com --web --git-protocol https
  exists=$(secret_exists)
fi

if [[ "$exists" == true ]]; then
  printf '%s уже настроен.\n' "$secret"
  exit 0
fi

if [[ ! -s "$bundle" ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 12000 -subj '/CN=Mezfit Android Test' \
    -keyout "$work/key.pem" -out "$work/certificate.pem" 2> "$work/openssl.log" || {
      cat "$work/openssl.log" >&2
      exit 1
    }
  {
    openssl pkcs8 -topk8 -nocrypt -in "$work/key.pem" -outform DER | base64 -w0
    printf '\n'
    openssl x509 -in "$work/certificate.pem" -outform DER | base64 -w0
    printf '\n'
  } > "$work/bundle"
  ln -- "$work/bundle" "$bundle"
fi

exists=$(secret_exists)
if [[ "$exists" == true ]]; then
  printf '%s уже настроен.\n' "$secret"
  exit 0
fi
gh secret set "$secret" --app actions --repo "$repo" < "$bundle"
printf 'Резервная копия ключа находится в %s.\n' "$bundle"
