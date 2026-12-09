#!/usr/bin/env bash
# Verificação antes de enviar: lint (eslint) + todos os testes. Mostra só problemas e o total, para ser rápido de ler.
# Uso: tools/check.sh            (RC_LIBS=pasta com leaflet.js/leaflet.css/leaflet-rotate.js, se não estiverem em tests/libs)
set -u
cd "$(dirname "$0")/.."
LINT=${RC_LINT:-/tmp/rc-lint}
if [ ! -x "$LINT/node_modules/.bin/eslint" ]; then
  mkdir -p "$LINT" && (cd "$LINT" && npm init -y >/dev/null 2>&1 && npm i -s eslint@8.57.0 >/dev/null 2>&1)
fi
echo "== lint"
"$LINT/node_modules/.bin/eslint" -c .eslintrc.json --quiet js/ sw.js && echo "lint: sem erros"
echo "== testes"
RC_QUIET=1 RC_OUT=${RC_OUT:-/tmp/rc-out} python3 tests/test_app.py 2>&1 | tail -40
