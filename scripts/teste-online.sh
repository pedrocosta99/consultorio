#!/usr/bin/env bash
# Versão de teste online (só dados fictícios). Roteiro: docs/TESTE-ONLINE.md
#
#   scripts/teste-online.sh preparar            uma vez: serviços, conta do app, senha do banco
#   scripts/teste-online.sh publicar            monta a imagem e publica
#   scripts/teste-online.sh convidar <e-mail>   cria o consultório da pessoa e mostra o link
#   scripts/teste-online.sh desligar            tira o app do ar (o banco sai pelo painel do Neon)
#
# Usa o login do `gcloud` desta máquina. A senha do banco fica só no Secret Manager.
set -euo pipefail

PROJETO=consultorio-stg
REGIAO=southamerica-east1
SERVICO=consultorio-teste
SEGREDO=consultorio-teste-banco
CONTA="$SERVICO@$PROJETO.iam.gserviceaccount.com"
MONTAGEM="consultorio-montagem@$PROJETO.iam.gserviceaccount.com"
FONTES="gs://${PROJETO}_cloudbuild"
IMAGEM="$REGIAO-docker.pkg.dev/$PROJETO/consultorio/app"

cd "$(dirname "$0")/.."
g() { gcloud --project "$PROJETO" --quiet "$@"; }
endereco() { g run services describe "$SERVICO" --region "$REGIAO" --format 'value(status.url)'; }

# Lê o endereço do banco em $url, sem mostrar, e pergunta de novo até vir um que sirva.
pedir_banco() {
  # Descarta o que sobrou no teclado (ex.: o Enter de comandos colados juntos).
  while read -rs -t 1 _; do :; done </dev/tty
  while true; do
    printf '\nCole o endereço do banco no Neon e aperte Enter (não aparece na tela): ' >/dev/tty
    read -rs url </dev/tty
    echo >/dev/tty
    # O painel também oferece o comando psql '…': aproveita só o endereço.
    url="$(printf %s "$url" | grep -oE "postgres(ql)?://[^'\"[:space:]]+" || true)"
    case "$url" in
      "") echo "Não veio um endereço. Ele começa com postgresql://" ;;
      *-pooler.*) echo 'Este é o endereço com "pooler". No painel, em Connect, desligue "Connection pooling" e copie de novo.' ;;
      *\**) echo "A senha veio escondida (****). No painel, clique em Show password ou use o botão de copiar." ;;
      postgres*://*:*@*.neon.tech/consultorio | postgres*://*:*@*.neon.tech/consultorio\?*) return ;;
      *.neon.tech/*) echo 'Faltou a senha ou é outro banco. No painel, em Connect, escolha o banco "consultorio".' ;;
      *) echo "Este endereço não é do Neon." ;;
    esac
  done
}

preparar() {
  g services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com identitytoolkit.googleapis.com
  g artifacts repositories describe consultorio --location "$REGIAO" >/dev/null 2>&1 ||
    g artifacts repositories create consultorio --location "$REGIAO" --repository-format docker
  # Guarda só as 2 últimas imagens, para ficar no espaço grátis.
  local regra
  regra="$(mktemp)"
  cat >"$regra" <<'JSON'
[
  {"name": "apagar", "action": {"type": "Delete"}, "condition": {"tagState": "any", "olderThan": "1d"}},
  {"name": "guardar", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 2}}
]
JSON
  g artifacts repositories set-cleanup-policies consultorio --location "$REGIAO" --policy "$regra" --no-dry-run
  rm -f "$regra"

  g iam service-accounts describe "$CONTA" >/dev/null 2>&1 ||
    g iam service-accounts create "$SERVICO" --display-name "App da versão de teste"

  g secrets describe "$SEGREDO" >/dev/null 2>&1 || g secrets create "$SEGREDO" --replication-policy automatic
  local url
  pedir_banco
  printf %s "$url" | g secrets versions add "$SEGREDO" --data-file=-
  # O app só pode ler este segredo, e mais nada no projeto.
  g secrets add-iam-policy-binding "$SEGREDO" --member "serviceAccount:$CONTA" --role roles/secretmanager.secretAccessor >/dev/null
  echo "Pronto. Falta ligar o login no painel (docs/TESTE-ONLINE.md) e publicar."
}

# Conta que só monta a imagem: lê o código enviado, grava no repositório de imagens e escreve o
# registro da montagem. Em projetos novos, a conta padrão do Google vem sem permissão nenhuma.
preparar_montagem() {
  local nova=""
  if ! g iam service-accounts describe "$MONTAGEM" >/dev/null 2>&1; then
    g iam service-accounts create consultorio-montagem --display-name "Montagem da imagem"
    nova=1
    sleep 15 # a conta nova demora a ser reconhecida
  fi
  g storage buckets describe "$FONTES" >/dev/null 2>&1 || g storage buckets create "$FONTES"
  g storage buckets add-iam-policy-binding "$FONTES" --member "serviceAccount:$MONTAGEM" --role roles/storage.objectViewer >/dev/null
  g artifacts repositories add-iam-policy-binding consultorio --location "$REGIAO" --member "serviceAccount:$MONTAGEM" --role roles/artifactregistry.writer >/dev/null
  g projects add-iam-policy-binding "$PROJETO" --member "serviceAccount:$MONTAGEM" --role roles/logging.logWriter --condition None >/dev/null
  if [[ -n "$nova" ]]; then
    echo "Permissões criadas. Esperando 1 minuto para elas valerem…"
    sleep 60
  fi
}

publicar() {
  : "${FIREBASE_CHAVE:?Defina FIREBASE_CHAVE (chave web do Firebase, que é pública)}"
  [[ -z "$(git status --porcelain)" ]] || { echo "Há mudanças sem commit: publique só o que está no git."; exit 1; }
  local versao
  versao="$(git rev-parse --short HEAD)"
  if g artifacts docker images describe "$IMAGEM:$versao" >/dev/null 2>&1; then
    echo "A imagem $versao já está montada."
  else
    preparar_montagem
    g builds submit --region "$REGIAO" --config scripts/teste-online.build.yaml --substitutions "_IMAGEM=$IMAGEM:$versao" .
  fi
  # --no-invoker-iam-check: o endereço abre para qualquer um, e quem barra é o login do app.
  g run deploy "$SERVICO" --region "$REGIAO" --image "$IMAGEM:$versao" --service-account "$CONTA" \
    --no-invoker-iam-check --min-instances 0 --max-instances 1 --concurrency 40 --cpu 1 --memory 512Mi --timeout 60 \
    --set-env-vars "CONSULTORIO_AMBIENTE=teste,FIREBASE_PROJETO=$PROJETO,FIREBASE_CHAVE=$FIREBASE_CHAVE" \
    --set-secrets "DATABASE_URL=$SEGREDO:latest"
  local url
  url="$(endereco)"
  if ! curl -fsS --max-time 60 "$url/api/pronto" >/dev/null; then
    echo "Publicado em $url, mas o app não conseguiu falar com o banco."
    exit 1
  fi
  echo "No ar: $url"
  echo "Na primeira vez, autorize ${url#https://} em Firebase > Authentication > Configurações > Domínios autorizados."
}

convidar() {
  local email="${1:?Uso: scripts/teste-online.sh convidar <e-mail>}" imagem
  [[ "$email" == *@*.* ]] || { echo "\"$email\" não é um e-mail."; exit 1; }
  g run services describe "$SERVICO" --region "$REGIAO" >/dev/null 2>&1 || { echo "O app ainda não está no ar: rode antes o publicar."; exit 1; }
  docker info >/dev/null 2>&1 || { echo "Abra o Docker e tente de novo."; exit 1; }
  imagem="$(g run services describe "$SERVICO" --region "$REGIAO" --format 'value(spec.template.spec.containers[0].image)')"
  gcloud auth configure-docker "$REGIAO-docker.pkg.dev" --quiet >/dev/null 2>&1
  CONSULTORIO_URL="$(endereco)" DATABASE_URL="$(g secrets versions access latest --secret "$SEGREDO")" \
    docker run --rm --platform linux/amd64 -e DATABASE_URL -e CONSULTORIO_URL -e CONSULTORIO_AMBIENTE=teste "$imagem" \
    node dist/api/convidar.js "$email" --teste
}

desligar() {
  gcloud --project "$PROJETO" run services delete "$SERVICO" --region "$REGIAO"
  echo "Para apagar também o banco, exclua o projeto no painel do Neon."
}

case "${1:-}" in
  preparar | publicar | desligar) "$1" ;;
  convidar) convidar "${2:-}" ;;
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
