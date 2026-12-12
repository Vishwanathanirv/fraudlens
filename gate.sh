cd "$(dirname "$0")"
npx eslint . 2>&1 | tail -3
npm run typecheck 2>&1 | tail -1
npx vitest run 2>&1 | grep -E "Tests |FAIL"
for i in 1 2; do npx playwright test 2>&1 | grep -E "passed|failed|^\s+x |✘"; done
echo GATE_DONE
