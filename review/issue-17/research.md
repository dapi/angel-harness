# Issue 17 — LiteLLM capabilities research

Проверено 08.12.2026, 20:50 UTC. Исследование read-only; inference-запросы, обновление приложений, БД и production не выполнялись. Это отчёт исследования, не подтверждение реализации.

## Вывод

Нужен небольшой патч discovery/контракта/adoption в Angel Harness, а не замена gateway и не обязательное обновление DSH. Уже установленный LiteLLM предоставляет vision/reasoning metadata обычному клиентскому ключу. Обновление LiteLLM рекомендовано отдельно по безопасности и исправлениям inference; оно само по себе не исправит Fetch Harness.

## Проверенные версии

| Объект | Результат |
|---|---|
| Angel Harness | 0.1.2, office3 |
| Upstream DSH HEAD | dsh-v0.2.3-alpha.4 (05.12.2026) |
| Последний DSH prerelease | dsh-v0.2.3-alpha.4, 05.12.2026, тот же SHA |
| Стабильный DSH | В опубликованных GitHub releases стабильного релиза нет; `/releases/latest` возвращает 404. Все 30 доступных releases — prerelease |
| Live LiteLLM | `registry.brandymint.ru/berriai/litellm:1.102.1` у deployments litellm, llm-gateway и harness-llm-spike; проверено Kubernetes API, context goga-office, namespace litellm |
| Последний стабильный LiteLLM | v1.112.3, опубликован 07.12.2026 |
| LTS-кандидат | v1.108.17, 24.11.2026; release обозначен LTS |

Live image tag проверен, содержимое wheel/образа и digest не проверялись. Версия ниже означает tag deployment, не независимую аттестацию бинарника.

## DSH

`packages/llm/llm-pi-ai/src/discovery.ts` в нашем HEAD и latest upstream побайтно одинаков. Следовательно, обновление на alpha.4 не добавляет нужного импорта. OpenAI-compatible listing не разбирает supports_vision/supports_reasoning, не вызывает LiteLLM info endpoint; inputModalities устанавливается для встроенного каталога. Последняя история этого файла относится к credentials и Gemini discovery, не к LiteLLM capabilities.

Latest `packages/llm/llm/src/index.ts`, нормализация discoverModels, сохраняет id/name/contextWindow/maxTokens/inputModalities, но не reasoningEfforts. Поэтому одной дополнительной HTTP-загрузки недостаточно. Поиск issues по `vision reasoning discovery` результатов не дал; это не исчерпывающий аудит всех PR и сторонних плагинов.

Источники: [discovery alpha.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/llm/llm-pi-ai/src/discovery.ts), [контракт/нормализация](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/llm/llm/src/index.ts), [releases](https://github.com/deepseek-ai/deepseek-harness/releases).

## Live LiteLLM — ключ и границы каталога

Использован существующий ordinary client key из pass, не master key. Ключ читался в память процесса, выводились только HTTP status, количество строк, имена полей и allowlisted capabilities; raw ответы, litellm_params и секреты не сохранялись.

| Запрос к пользовательскому gateway | Результат |
|---|---|
| `/v1/models` | HTTP 200, 10 моделей; поля id/created/object/owned_by/mode/max_input_tokens/max_output_tokens; vision/reasoning отсутствуют |
| `/v1/model/info` | HTTP 200, 10 моделей; множество model_name точно совпадает с ID из `/models` |
| `/model_group/info` | HTTP 404 |

У всех 10 строк supports_vision=true и supports_reasoning=true. supported_openai_params включает reasoning_effort. Есть дополнительные поля supports_none/minimal/low/xhigh/max_reasoning_effort, reasoning_effort_levels и default_reasoning_effort. В выборке последние два равны null, supports_low_reasoning_effort тоже null; none различается по маршрутам. Поэтому предположение «LiteLLM вообще не сообщает ничего об уровнях» слишком сильное: дополнительные подсказки есть, но полного достоверного набора уровней здесь нет. Null нельзя превращать в false или угадывать low/medium/high; наличие supported parameter не доказывает допустимость каждого его значения.

Совпадение 10 ID — положительный smoke конкретного ключа, не доказательство ACL всех ключей. Отрицательная проверка запрещённой модели и второй ограниченный ключ в этом исследовании не выполнялись. Private LAN gateway отдельно отдаёт 99 моделей, без auth; это другой trust boundary, а не свидетельство утечки 99 моделей через пользовательский endpoint.

Latest LiteLLM `proxy_server.py` сохраняет authenticated model routes и отдельный paginated `/v2/model/info`; v2 требует DB и имеет свои параметры фильтрации. Нельзя без проверки заменить v1 на v2 или считать любой info endpoint безопасной проекцией каталога. Парсер должен принимать только allowlist metadata и пересекать с `/models` того же ключа; не сохранять raw litellm_params, URL, headers и credentials. Не делать административный fallback.

## Ранее сделанный прототип

Исходник и тесты найдены в клиентском репозитории-владельце: `repo://dapi/sss-infra/scripts/probe-dsh-catalog.py`, `scripts/test_probe_dsh_catalog.py`; исследование — `docs/specs/dsh-gateway-catalog-options.md`. Это отдельный read-only CLI-конвертер, не Fetch plugin. Он объединяет `/models` с `/model/info`, ограничивает каталог listing, пересекает vision у duplicate deployments, берёт минимум лимитов и не импортирует reasoning. Клиентские credentials/адреса/код не переносились в приложение. Можно переиспользовать принцип и разработать продуктовые synthetic fixtures независимо. Клиентский live probe повторно не запускался.

## Обновлять ли LiteLLM

Да, рекомендовано вынести в отдельную infra-задачу. 1.102.1 попадает в опубликованный affected range критического [GHSA-7hp6-4w63-5g45](https://github.com/BerriAI/litellm/security/advisories/GHSA-7hp6-4w63-5g45) (cross-domain salt key privilege escalation; patch 1.102.2 для соответствующей ветки) и high [GHSA-2rwg-2wh4-7c4f](https://github.com/BerriAI/litellm/security/advisories/GHSA-2rwg-2wh4-7c4f) (authenticated credential exfiltration; исправления более поздних веток). Это version-range finding, не доказательство эксплуатации или применимости всех предпосылок к нашей конфигурации. Секреты не ротировались; активные security probes не проводились. Другие опубликованные advisories затрагивают tenant spend/cache visibility и Enterprise file read; applicability зависит от edition и функций. Исчерпывающий security audit не выполнен.

Практический первичный кандидат для staging — pinned v1.108.17 LTS, а не floating lts. Последняя stable v1.112.3 — альтернативный кандидат при необходимости новых функций после полного сравнения миграций. Release notes v1.108.17 содержат полезные исправления пустых streamed tool arguments, DeepSeek effort на Messages, Claude/OpenAI thinking conversion, key budget bypass. v1.112.3 чинит DB sslmode=verify-ca и shared-Postgres connection exhaustion, появившиеся в 1.112.0/1.111.0; это не причина самостоятельно переходить на эту ветку.

Upgrade notes «No action needed» для patch не означают бесшовный прыжок с 1.102.1. Среди более поздних изменений есть MCP DCR opt-in и Azure credential precedence. Полная цепочка release notes 1.102.1→target, Prisma migrations и применимость Azure/MCP/Enterprise к каждому deployment ещё должны быть проверены до допуска к production. На этом основании нельзя заявлять production-ready upgrade или выбирать 1.112.3 без staging.

Источники: [1.112.3](https://github.com/BerriAI/litellm/releases/tag/v1.112.3), [1.108.17 LTS](https://github.com/BerriAI/litellm/releases/tag/v1.108.17), [advisories](https://github.com/BerriAI/litellm/security/advisories).

## Рекомендуемая реализация #17

1. Явный LiteLLM discovery mode внутри текущего адаптера, не второй владелец settings namespace. Без автоматической отправки ключа на другой origin. `/models` — граница доступности; `/v1/model/info` — необязательное обогащение тем же ключом, с безопасным fallback на обычный listing при 403/404/timeout.
2. Расширить discovery contract и нормализацию для подтверждённых reasoning metadata. Unknown/false/true различать. Boolean supports_reasoning не должен автоматически создавать уровни и wire protocol; для неполных данных оставить ручную настройку либо отдельную server policy.
3. Сохранить explicit overrides; для обновления уже добавленных моделей нужен явный refresh с diff, не только добавление новых записей. Vision input не путать с image generation.
4. Для alias с несколькими deployment/fallback учитывать все реальные backend; неподтверждённый fallback не может наследовать vision/reasoning обещания только от primary.
5. Synthetic тесты контракта, malformed/null/false, duplicate aliases, отсутствие info endpoint, ограниченный ключ; затем UI save/reload и реальный image/reasoning smoke. Никакой из этих implementation acceptance ещё не пройден.

## Staging и rollback обновления gateway

Infra owner: `~/code/brandymint/infra`. Зафиксировать текущий image digest, Helm desired state, конфигурацию и проверенный backup PostgreSQL двух DB-backed deployments. Развернуть изолированную копию с отдельной восстановленной БД и pinned digest, проверить migrations и отсутствие production callbacks/usage writes. Матрица: ordinary/restricted key listing+info и отрицательный ACL, OpenAI/Anthropic/Responses, streaming tool args, vision, reasoning, embeddings, usage/budgets, retries/fallback и OAuth bridge. Не обновлять все три deployments одновременно.

Rollback — старый pinned image + совместимая конфигурация; при несовместимых schema migrations восстановление snapshot БД с заранее согласованным окном потери новых записей. Нельзя считать downgrade контейнера откатом БД. После staging — отдельное решение пользователя/infra procedure о production rollout. В рамках этой исследовательской части deploy, restart, migration, inference и изменение ключей не выполнялись.
