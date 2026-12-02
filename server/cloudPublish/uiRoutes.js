"use strict";

// HTTP routes of the desktop "publish to iPhone" screen: /api/publish/*. Every request passes the
// local-only guard first (uiGuard.js). Answers are JSON with a Russian `userMessage`; the English
// technical `detail` of an error is secret-free (the shared publisher code never puts a URL, token or
// body into a message) and is only meant for the "details" line of the screen.

const { checkLocalRequest, newToken, TOKEN_HEADER } = require("./uiGuard");
const { CODES } = require("./common");
const { PUBLICATION_ERROR_CODES } = require("../publication/approvalStore");

const BODY_MAX_BYTES = 8 * 1024;

const USER_MESSAGES = Object.freeze({
  [CODES.CONFIG]: "Публикация не настроена. Добавьте в .env адрес проекта Supabase, публичный ключ и e-mail владельца (см. docs/PUBLISH_TO_IPHONE.md).",
  [CODES.AUTH]: "Не удалось войти: проверьте пароль.",
  [CODES.NOT_OWNER]: "Эта учётная запись не владелец проекта. Ничего не изменено.",
  [CODES.LOCKED]: "Слишком много неудачных попыток входа. Подождите несколько минут.",
  [CODES.MIGRATION]: "В Supabase ещё нет таблицы для текста. Примените миграцию supabase/migrations/20261121000100_episode_transcripts.sql (SQL Editor) и составьте план заново. Ничего не изменено.",
  [CODES.SESSION]: "Вход в облако закончился, или план больше не действует. Войдите заново и составьте план.",
  [CODES.NEEDS_APPROVAL]: "Сначала утвердите занятие: звук или данные изменились или ещё не утверждены.",
  [CODES.REVIEW_STALE]: "Занятие изменилось, пока вы смотрели. Проверьте его заново и утвердите ещё раз.",
  [CODES.STALE_PLAN]: "План устарел: изменилось занятие, утверждение или облако. Ничего не изменено. Составьте план заново.",
  [CODES.PROVENANCE]: "Пакет не совпадает с тем, что вы утвердили. Ничего не отправлено.",
  [CODES.PACKAGE_INVALID]: "Не удалось подготовить пакет публикации. Ничего не отправлено.",
  [CODES.PACKAGE_CHANGED]: "Файл звука изменился во время публикации. Ничего не отправлено. Составьте план заново.",
  [CODES.BLOCKED]: "План заблокирован (см. причины выше). Ничего не изменено.",
  [CODES.NETWORK]: "Нет связи с Supabase. Ничего не потеряно: повторите, это безопасно.",
  [CODES.HTTP]: "Supabase не смог выполнить запрос. Повторите позже, это безопасно.",
  [CODES.DENIED]: "Supabase отказал в доступе. Проверьте, что вы вошли как владелец и применены миграции.",
  [CODES.CONFLICT]: "В облаке уже есть другой файл по этому пути. Он не перезаписан. Ничего не изменено.",
  [CODES.PRECONDITION]: "Данные в облаке изменились, пока шла публикация. Дальше ничего не менялось. Составьте план заново.",
  [CODES.INCOMPLETE_LISTING]: "Не удалось получить полный список записей в облаке. Ничего не изменено. Повторите.",
  [CODES.VERIFY_FAILED]: "Загруженный звук не совпал с утверждённым при проверке. Запись в каталог не добавлена. Составьте план заново.",
  [CODES.TOO_LARGE]: "Файл слишком большой для частного хранилища (предел 50 МБ).",
  [CODES.BUSY]: "Сейчас идёт публикация или подготовка плана. Дождитесь окончания: выйти и отменить пока нельзя.",
  [CODES.STORAGE]: "Не удалось безопасно прочитать, сохранить или удалить запомненный вход. Проверьте доступ к хранилищу и попробуйте снова.",
  [CODES.REMOTE_SIGNOUT]: "Локальный вход удалён, но Supabase не подтвердил выход. Удалённая сессия может оставаться активной; отзовите её в Supabase, если это необходимо.",
  [CODES.LOGOUT_INCOMPLETE]: "Не удалось удалить запомненный вход, а Supabase не подтвердил выход. Локальные учётные данные могут сохраниться, а удалённая сессия может оставаться активной; проверьте хранилище и отзовите сессию в Supabase, если это необходимо.",
  [CODES.USAGE]: "Неверный запрос.",
  [CODES.NOT_CONFIRMED]: "Подтверждение не введено. Ничего не удалено.",
  [CODES.FORBIDDEN]: "Этот запрос разрешён только странице приложения на этом компьютере.",
  [PUBLICATION_ERROR_CODES.NOT_STUDY_READY]: "Это тестовая запись или занятие без звука. Публиковать можно только занятия с настоящей озвучкой.",
  [PUBLICATION_ERROR_CODES.AUDIO_MISSING]: "Файл звука этого занятия не найден в библиотеке.",
  [PUBLICATION_ERROR_CODES.EPISODE_NOT_FOUND]: "Такого занятия нет в библиотеке.",
  [PUBLICATION_ERROR_CODES.INVALID_ID]: "Неверный номер занятия.",
  [PUBLICATION_ERROR_CODES.APPROVALS_UNREADABLE]: "Файл утверждений повреждён. Он не изменён; исправьте его вручную.",
  [PUBLICATION_ERROR_CODES.APPROVALS_WRITE_FAILED]: "Не удалось записать утверждение.",
  [PUBLICATION_ERROR_CODES.EXPORT_FAILED]: "Не удалось подготовить пакет: звук изменился при копировании. Повторите."
});

const STATUS_BY_CODE = Object.freeze({
  [CODES.AUTH]: 401, [CODES.NOT_OWNER]: 403, [CODES.LOCKED]: 429, [CODES.SESSION]: 409, [CODES.STALE_PLAN]: 409, [CODES.NOT_CONFIRMED]: 400,
  [CODES.REVIEW_STALE]: 409, [CODES.BUSY]: 409, [CODES.NEEDS_APPROVAL]: 409, [CODES.PRECONDITION]: 409, [CODES.CONFIG]: 412,
  [CODES.USAGE]: 400, [CODES.FORBIDDEN]: 403, [CODES.MIGRATION]: 412, [CODES.STORAGE]: 500, [CODES.REMOTE_SIGNOUT]: 502, [CODES.LOGOUT_INCOMPLETE]: 502, [PUBLICATION_ERROR_CODES.EPISODE_NOT_FOUND]: 404, [PUBLICATION_ERROR_CODES.NOT_STUDY_READY]: 409,
  [PUBLICATION_ERROR_CODES.AUDIO_MISSING]: 409, [CODES.NETWORK]: 502, [CODES.HTTP]: 502
});

function describeError(error) {
  const code = (error && error.code) || "PUBLISH_UNEXPECTED";
  const known = USER_MESSAGES[code];
  return {
    http: error && error.notFound ? 404 : (STATUS_BY_CODE[code] || (known ? 422 : 500)),
    body: {
      status: "error",
      code,
      userMessage: known || "Не удалось выполнить действие. Ничего не изменено; повторите позже."
    },
    // Only the publisher's own messages (secret-free by construction) may be shown as technical detail.
    detailText: /^PUBLIC(ATION|H)/.test(String(code)) || /^PUBLISH_/.test(String(code)) ? String((error && error.message) || "").slice(0, 400) : ""
  };
}

function send(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_MAX_BYTES) { reject(Object.assign(new Error("body too large"), { code: CODES.USAGE })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
        resolve(value);
      } catch {
        reject(Object.assign(new Error("body is not a JSON object"), { code: CODES.USAGE }));
      }
    });
    req.on("error", reject);
  });
}

const str = (value, max) => (typeof value === "string" && value.length <= max ? value : "");

// `handle` returns true when the request was for /api/publish/* (and was answered), false otherwise.
function createPublishRoutes({ service, token = newToken(), canonicalOnly = false }) {
  async function handle(req, res, url) {
    if (!url.pathname.startsWith("/api/publish/")) return false;
    const method = req.method;
    const isWrite = method !== "GET";
    const isConfig = method === "GET" && url.pathname === "/api/publish/config";

    const verdict = checkLocalRequest(req, { token, needsToken: !isConfig, isWrite });
    if (!verdict.ok) {
      send(res, 403, { status: "error", code: CODES.FORBIDDEN, userMessage: USER_MESSAGES[CODES.FORBIDDEN] });
      return true;
    }
    try {
      if (isConfig) {
        send(res, 200, { status: "ok", ...service.describeConfig(), canonicalOnly, token });
        return true;
      }
      if (canonicalOnly) {
        // Share the guarded account session, never its A catalog comparison or publication jobs.
        if (method === "GET" && url.pathname === "/api/publish/cloud-status") {
          send(res, 200, { status: "ok", session: service.session() });
          return true;
        }
        if (method !== "POST" || !["/api/publish/login", "/api/publish/logout"].includes(url.pathname)) {
          send(res, 410, { status: "error", userMessage: "Отдельная публикация отключена. Занятия сохраняются в облачной библиотеке." });
          return true;
        }
      }
      const episode = /^\/api\/publish\/episodes\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && episode) {
        send(res, 200, { status: "ok", episode: await service.episodeStatus(decodeURIComponent(episode[1])) });
        return true;
      }
      if (method === "GET" && url.pathname === "/api/publish/cloud-status") {
        send(res, 200, { status: "ok", ...(await service.cloudStatus()) });
        return true;
      }
      const jobMatch = /^\/api\/publish\/jobs\/([0-9a-f]{1,64})$/.exec(url.pathname);
      if (method === "GET" && jobMatch) {
        send(res, 200, { status: "ok", job: service.job(jobMatch[1]) });
        return true;
      }
      if (method === "POST") {
        const body = await readJson(req);
        if (url.pathname === "/api/publish/approve") {
          send(res, 200, { status: "ok", episode: await service.approve({ lessonId: str(body.lessonId, 64), revision: str(body.revision, 64), metadataHash: str(body.metadataHash, 100) }) });
          return true;
        }
        if (url.pathname === "/api/publish/login") {
          send(res, 200, { status: "ok", session: await service.login({ password: str(body.password, 256), remember: body.remember === true }) });
          return true;
        }
        if (url.pathname === "/api/publish/logout") {
          send(res, 200, { status: "ok", session: await service.logout() });
          return true;
        }
        if (url.pathname === "/api/publish/refresh-status") {
          send(res, 200, { status: "ok", ...(await service.refreshStatuses()) });
          return true;
        }
        if (url.pathname === "/api/publish/plan") {
          const result = await service.plan({ lessonId: str(body.lessonId, 64), operationId: str(body.operationId, 100) });
          send(res, 200, { status: "ok", plan: result });
          return true;
        }
        if (url.pathname === "/api/publish/unpublish-plan") {
          const result = await service.planUnpublish({ lessonId: str(body.lessonId, 64), operationId: str(body.operationId, 100), allowEmptyCatalog: body.allowEmptyCatalog === true });
          send(res, 200, { status: "ok", plan: result });
          return true;
        }
        if (url.pathname === "/api/publish/jobs") {
          send(res, 202, { status: "ok", ...service.startJob({ operationId: str(body.operationId, 100), planId: str(body.planId, 64), kind: str(body.kind, 20), confirmation: str(body.confirmation, 40) }) });
          return true;
        }
        if (url.pathname === "/api/publish/cancel") {
          await service.cancel(str(body.operationId, 100));
          send(res, 200, { status: "ok" });
          return true;
        }
      }
      send(res, 404, { status: "error", code: "PUBLISH_NOT_FOUND", userMessage: "Неизвестный запрос." });
    } catch (error) {
      const described = describeError(error);
      send(res, described.http, { ...described.body, detail: described.detailText });
    }
    return true;
  }
  return { handle, token };
}

module.exports = { createPublishRoutes, USER_MESSAGES, describeError, TOKEN_HEADER };
