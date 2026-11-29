# Прямое чтение публичных GIF в браузерной версии

Браузерная сессия использует Yandex Object Storage напрямую. Dexie Cloud остаётся
источником метаданных. PLAN/FACT сохраняют прежние канонические ссылки:
преобразование выполняется только при отображении и прогреве HTTP-кеша.
Telegram Mini App сохраняет существующие маршруты и резервный R2 для Базы 2.

- База 1: `exercises/base1/<datasetGitRevision>/<four-digit-id>.gif`.
  Источник — публичный GitHub `hasaneyldrm/exercises-dataset` на точной ревизии
  из `shared/approved-exercise-media.json`; соответствие ID и пути берётся из
  `data/exercises.json` той же ревизии. Всего 1324 GIF. R2/D1 не читаются.
- База 2: существующие `exercises/base2/v1/<SHA-256 GIF>.gif` и `.webp`.
  Имена и идентификаторы в Dexie не меняются; кеш IndexedDB сохраняется.
  В браузере не выполняется резервный запрос к Worker.
- Личные изображения и медиа обсуждений не входят в этот публичный транспорт.
  Не расширять доступ к ним и не переносить их в публичный префикс.

## Подготовка бакета

В существующем бакете `mezfit-comm-poc-20261106` владелец отдельно подтверждает
изменение политики. Добавить (не заменять существующие правила) два правила:

```json
[
  {
    "Sid": "MezfitBase1Read",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::mezfit-comm-poc-20261106/exercises/base1/*",
    "Condition": { "Bool": { "aws:SecureTransport": "true" } }
  },
  {
    "Sid": "MezfitBase1Publish",
    "Effect": "Allow",
    "Principal": { "CanonicalUser": "REPLACE-WITH-YC_DEPLOY_SA_ID" },
    "Action": "s3:PutObject",
    "Resource": "arn:aws:s3:::mezfit-comm-poc-20261106/exercises/base1/*",
    "Condition": { "Null": { "s3:if-none-match": "false" } }
  }
]
```

Сохранить действующие правила Base 2 и чата. Не включать публичные LIST,
PUT, DELETE или изменение ACL. В CORS бакета добавить разрешение GET/HEAD
для `https://mezfit.online` и `https://mezfit.ru`, сохранив существующие
origins, методы и заголовки Mini App. Пример отдельного правила:

```json
{
  "ID": "MezfitBrowserPublicExerciseRead",
  "AllowedOrigins": ["https://mezfit.online", "https://mezfit.ru"],
  "AllowedMethods": ["GET", "HEAD"],
  "MaxAgeSeconds": 300
}
```

CORS применяется на уровне бакета; он не выдаёт разрешений на S3-объекты.
Не менять ACL других префиксов.

## Публикация и проверка

1. После merge запустить на main workflow **Publish browser exercise media to Yandex**,
   введя `PUBLISH_BROWSER_EXERCISE_MEDIA`. Запуск разрешён только владельцу.
2. Оператор сначала проверяет существующие GIF и WebP Базы 2 из обоих
   браузерных origins. Затем загружает 1324 исходных GIF Базы 1 из закреплённой
   ревизии GitHub, проверяет GIF-формат, публикует условным PUT и сравнивает
   байты, MIME и CORS публичного GET для каждого браузерного origin.
   Конфликтующий существующий объект не перезаписывается.
3. Ожидать итог `Verified 1324 Base 1 GIFs and representative Base 2 media from both browser origins.`
4. После публикации браузерного фронтенда проверить список и детали обеих баз,
   а также существующую тренировку/программу. В Network медиа публичных
   упражнений должны идти непосредственно в Yandex Object Storage, без
   запросов к Worker. Проверить, что Mini App работает как прежде.

Не запускать публикацию на PR/push. PR сам по себе не изменяет бакет,
CORS или IAM. Никаких изменений каталога Dexie Cloud не требуется.
