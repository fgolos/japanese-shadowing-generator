# Переход на единый каталог

**Не инструкция к немедленному запуску.** Зафиксируйте проверенный Git SHA, независимый носитель, согласованные категории, окно остановки и бюджет. До отдельного решения владельца допустимы только синтетические данные. Откат SQL с удалением таблиц не является способом отката библиотеки.

1. Остановите Windows-приложения всех worktree, публикацию и workers. Запретите изменения до конца сверки. Сделайте по [инструкции #140](LOCAL_LIBRARY_BACKUP_RESTORE.md) inventory, backup, verify и пробный restore каждого из двух наборов корней на отдельный диск. Запишите SHA-256 отдельно. Восстановление только в новые каталоги. Не переносите `.env`, пароли, JWT, ключи провайдеров, raw logs; локальная копия неизвестного файла не означает разрешение на его загрузку.
2. Согласуйте доступ к реальному проекту и чтение частных данных **до** экспорта. Проверьте владельца, private buckets, применённые миграции и хеш файла `supabase/migrations/20261129000200_cloud_library.sql`. Если таблиц нет, только владелец после отдельного решения применяет проверенный SQL через редактор проекта; никаких reset, `db push` наугад или замены политик. Старая библиотека всё ещё остаётся основной. Не запускайте генерацию. Для подготовки grant используйте opt-in Windows с новыми изолированными корнями; вход обычного владельца, затем согласие на звук, текст/изображения, сценарий/sync/метаданные/настройки, учебные данные и не содержащую секретов диагностику.
3. Создайте на защищённом диске локальный JSON `$sources`. Формат архивов и `mappings` см. в [описании источников](CUTOVER_SOURCES.md). Также нужны `ownerId`, `projectId` (точный origin), `localRoots` (для каждого `source`: `libraryRoot`, `publicationRoot`, `studyContextPath`, при наличии `artifactRoot`, `studyContextBackupPath`, `studyContextCorruptPath`), `spoolRoot`, `cacheRoot`, `consentPath`, `protectedRoots` (другие защищённые пути), `targets` (при конфликте ID: `{source,localId,episodeId}`), `quota` (`storage`, `database`, `egress`, для каждого `used` и `limit` в байтах). Сверьте **актуальное** потребление и запас на restore/readback, повторные чтения и воспроизведение. Стоимость сверх включённой квоты: **0**. При прогнозе от 80%, непроверенном остатке или недостаточном месте для независимой копии остановитесь. Пути абсолютные, владельцу доступны только его каталоги; никогда не публикуйте worksheet или plan в GitHub.
4. Укажите в PowerShell проверенные `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `CLOUD_PUBLISH_EMAIL` без `.env`. Пароль вводится только в скрытом терминальном запросе. После разрешения на чтение выполните команды ниже по одной; при ненулевом `$LASTEXITCODE` **не продолжайте**. `$legacy`, `$cloud`, `$restoreLegacy`, `$restoreCloud` и `$plan` — разные, ещё не существующие пути. После export занесите отпечаток в соответствующее поле `sha256` worksheet и отдельно сохраните его на независимом носителе.

   ```powershell
   npm run library:cutover -- export-legacy --sources $sources --out $legacy
   npm run library:cutover -- restore-legacy --sources $sources --out $restoreLegacy
   npm run library:cutover -- export-cloud --sources $sources --out $cloud
   npm run library:cutover -- restore-cloud --sources $sources --out $restoreCloud
   npm run library:cutover -- plan --sources $sources --out $plan
   ```

5. Проверьте `plan.json`, все source → episode → revision, active/previous, сохранённые версии, bytes и SHA-256. Ссылка `mappings` на совпадающий MP3 сама по себе не подтверждает происхождение исходников. Published-only без подтверждённых оригиналов, неразрешённый конфликт, pending или изменившийся источник блокирует переход; найдите настоящий пакет/разберите очередь и сделайте новый комплект копий. Сохраните все доступные байты, не подставляйте текущую редакцию вместо отсутствующей. Не маскируйте блокер ручной правкой plan. Новый `targets` ID не разрешает объединить две разные записи. Настройки UI, проигранная позиция и локальная история остаются локальными.
6. Только после согласия на **этот SHA плана**, named categories, SQL, перенос, конфигурацию, deployment и merge:

   До каждого `apply`, `resume` и `verify` обновите в worksheet фактические значения `quota.*.used` и UTC-метку `quotaObservedAt` (не старше часа). Изменение лимитов требует нового плана. Не используйте старый снимок панели потребления.

   ```powershell
   npm run library:cutover -- apply  --sources $sources --plan $plan --sha256 $hash
   # Только после разбора временного сбоя на неизменном наборе:
   npm run library:cutover -- resume --sources $sources --plan $plan --sha256 $hash
   npm run library:cutover -- verify --sources $sources --plan $plan --sha256 $hash
   ```

   Каждая операция имеет неизменные ID и предусловия. Журнал локальный; при потере подтверждения основание для продолжения — квитанция в БД, не последняя строка журнала. `verify` не пишет в облако. На ошибке не начинайте новый apply с другим ID или grant и не переключайте клиенты.

7. После успешной сверки включите Windows `CLOUD_LIBRARY_ENABLED=1`, `CLOUD_LIBRARY_CUTOVER_APPROVED=1`, `CLOUD_LIBRARY_CUTOVER_ROOT` — **новый** защищённый абсолютный путь вне исходников и checkout. Он не должен указывать на backup или прежний spool. Выполните вход/согласие в новом контексте. В конфигурации listener — public variables `LISTENER_CLOUD_LIBRARY_ENABLED=1` и `LISTENER_CLOUD_LIBRARY_CUTOVER_APPROVED=1`. Изменение переменной не меняет уже развёрнутую сборку: merge затронутого listener в `master` запускает production workflow. В согласованное окно владелец проверяет на Windows и физическом iPhone старое и новое занятие, MP3/текст/перемотку, reuse, replace/previous и pending/retry без повторной генерации. До PASS #144 остаётся открытой.

**После перехода.** Источник истины — облачный каталог. Cache проверяется и не заменяет backup. Не удаляйте pending spool, даже если сеть недоступна. При расхождении остановите создание, worker и новые передачи. Сделайте новый export/verify/restore *последнего* облачного состояния и очереди; сравните с исходным manifest, используя ID, revision и switch ID. Держите исходный режим только для чтения. Не переключайте запись на старую копию, если с момента cutover есть хотя бы одна новая/изменённая запись или непроверенный pending. В таком случае безопасный rollback — остановка с сохранёнными копиями до независимой сверки и восстановления разницы, а не стирание данных. Не удаляйте исходники, backup, квитанции или версии.

**CI.** `Cloud library integration / round-trip` проверяет scope и не поднимает Supabase для нерелевантного diff. Для полного ручного прогона выберите Actions → Cloud library integration → Run workflow → проверенную ветку; проверьте фактический SHA. Для финального SHA #144 обязателен полный, не skipped, одноразовый round-trip. Не запускайте Docker-фикстуру на рабочей/общей машине. Gate без доказательства — BLOCKED.
