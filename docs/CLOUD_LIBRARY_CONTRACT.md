# Контракт облачной библиотеки CloudLibrary

CloudLibrary — opt-in режим единого частного облачного каталога для новых занятий. По умолчанию используется существующий режим A: приложение не требует Supabase и не отправляет данные в облако.

**Статус: не активировать на реальных данных.** Ниже описан целевой контракт. Сквозная проверка чтения на чистом Windows-клиенте и iPhone, удалённого отката, восстановления pending-операций и привязки согласия к владельцу и проекту ещё не завершена.

Для нового занятия с включённым флагом и согласием локальное хранилище сохраняет маркер `cloud-library-owned` вместе с пакетом. Отсутствие облака, выход и перезапуск не снимают защиту: локальные переименование, избранное, удаление, замена и откат не могут менять такой пакет. Уже существующие локальные занятия маркер не получают. Это защита от локальной записи, не реализация облачного отката.

Spool публикует файлы и запись операции одним переименованием каталога. Повтор с тем же идентификатором сверяет manifest и всю опись. Неудачный удалённый отзыв согласия не включает передачу снова: локальный запрет записывается первым; подтверждение от сервера в этом случае всё ещё требуется.

## Активирование

Флаг `CLOUD_LIBRARY_ENABLED=1` включается только после явного согласия владельца. Кроме флага обязательны защищённые абсолютные значения `CLOUD_LIBRARY_SPOOL_ROOT`, `CLOUD_LIBRARY_CACHE_ROOT` и `CLOUD_LIBRARY_CONSENT_PATH`. Согласие хранится отдельно как версионный manifest с named categories:

- private audio;
- source text and images;
- generation script, sync, metadata and settings;
- study context and source settings;
- non-secret diagnostics.

Секреты `.env`, auth/session/provider credentials и raw logs не входят в package. Отзыв consent останавливает новые передачи и не удаляет существующие облачные записи.

## Каталог и редакции

В iPhone listener запросы к `library_catalog` и `library_transcripts` выключены по умолчанию. Отдельная настройка `LISTENER_CONFIG.cloudLibraryEnabled: true` разрешает чтение; сбой каталога не означает, что он пуст. Подписывать ссылку из `private-library` можно только для пути текущего владельца, занятия и редакции из полученного каталога.

Проверка `Cloud library integration` в PR поднимает временный Supabase в GitHub Actions, регистрирует синтетического владельца, проверяет сохранение, receipt, скачивание MP3 и синхронный текст через клиент listener. Успех этого теста не заменяет проверку генерации через UI, воспроизведения в браузере или восстановления на новом Windows-клиенте.

Supabase хранит отдельные owner-bound таблицы `library_catalog`, `library_revisions`, `library_operations` и `library_consents`, а immutable blobs — в private bucket `private-library`. Пути начинаются с owner UUID; Storage и RLS проверяют owner. Public `episodes` остаётся совместимым listener/catalog adapter текущего режима A.

Каждая операция имеет stable operation id, episode id, expected revision и manifest/hash. Upload никогда не перезаписывает immutable object. Cloud commit выполняется одним auth-checked PostgreSQL RPC с operation receipt и active/previous pointer switch; потерянный ACK восстанавливается по operation id. При сбое предыдущая playable revision остаётся active.

## Pending spool и cache

Полный immutable package сначала атомарно сохраняется в durable spool. Pending spool никогда не удаляется TTL и не считается cache. Повторная операция использует тот же operation id и не запускает AI/TTS. Readback проверяет size и SHA-256 до commit.

Read cache ограничен по объёму, но его подключение к чтению, выходу и истечению сессии ещё не завершено. Cache hit не подтверждает cloud commit. Потеря диска перед первым verified commit остаётся реальным риском; независимый backup необходим.

## Сбой и откат

Перед фиксацией новой ревизии RPC проверяет наличие аудио и manifest, размер аудио, размер переданного transcript и суммарный размер объектов ревизии. Это не доказательство SHA-256 содержимого Storage: загрузчик проверяет байты повторным скачиванием. Для нового занятия отсутствие текста или непригодные тайминги блокируют staging. Пользовательский облачный откат пока не реализован. Автоматическая очистка и миграция запрещены.

## РР·РѕР»СЏС†РёРѕРЅРЅР°СЏ РїСЂРѕРІРµСЂРєР°

Миграция `supabase/migrations/20261129000200_cloud_library.sql` предназначена только для локального изолированного Supabase. Rollback: `supabase/rollback/20261129000200_cloud_library_down.sql`.

Тестовый run:

```powershell
npm run test:m2 -- --test-name-pattern=CloudLibrary
```

В production SQL не применяется из этого PR. Настоящий upload, развёртывание iPhone, миграция существующих episodes и paid provider calls остаются отдельными owner-approved actions.
