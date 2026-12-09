# Claweb fork of tg-cli

Публичный форк [`miolamio/tg-cli`](https://github.com/miolamio/tg-cli) (MIT).
Здесь живут **наши** изменения CLI, которые нужны живым смоукам и e2e
платформы Claweb. Исходники upstream — не наши: мы их не переписываем.

## Ветки

| Ветка | Смысл | Коммиты |
|---|---|---|
| `main` | точная копия upstream `main` | **запрещены**, только `--ff-only` от `upstream` |
| `claweb` | наша линия: `main` + наши патчи | только через merge из `feature/*` |
| `feature/CLAWE-XXXX` | работа по тикету | PR в `claweb` |

`main` никогда не расходится с upstream: это база синка. Наши правки не
уезжают в upstream автоматически (PR туда — опционально, по желанию).

## Синк с upstream

```bash
git fetch upstream --tags
git checkout main && git merge --ff-only upstream/main
git checkout claweb && git merge main          # или rebase, если правим PR в upstream
git push origin main claweb
```

Конфликты решаются только в `claweb`; `main` остаётся чистым.

## Релиз для Claweb

1. merge `feature/*` → `claweb`;
2. тег `vX.Y.Z-claweb.N` (X.Y.Z — версия upstream, N — наш порядковый);
3. в `claweb_main` бампается пин `scripts/lib/tg-cli-pin.env`
   (`TG_CLI_SHA` = коммит тега) и артефакт пересобирается
   `scripts/tg-cli-install.sh --apply`.

`dist/` в репозиторий не коммитится — собирается из пина.

## Что здесь наше

- `feat/CLAWE-2494` — `tg message click` (нажатие инлайн-кнопки через
  `messages.getBotCallbackAnswer`) для живого смоука admin-seller.
- `feat/CLAWE-2667` — SDK `telegram` подменён npm-алиасом
  `npm:teleproto@1.236.0` (преемник gramJS, MTProto layer 236): чтение
  rich-сообщений `@claweb_bot` (`richMessage`/`richMarkdown`, гидратация
  `richMessage.part`). Импорты остаются `from 'telegram'`, поэтому синк с
  upstream конфликтует одной строкой `package.json`; когда upstream перейдёт
  на teleproto — алиас снять.

Правила Claweb (пин, артефакт, резолвер, сессии) описаны в
`claweb_main`: `docs/tg-cli.md`.
