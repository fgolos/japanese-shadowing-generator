"use strict";

// Isolated proof-of-concept page: owner login, the private catalog and one signed audio URL.
// All text goes in as plain text (never parsed as markup), the signed URL is kept only in the audio
// element, and the only thing stored is the tab-lifetime session in sessionStorage.

(function () {
  const lite = window.SupabaseLite;
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");
  const player = $("player");

  const sessionStore = {
    get() { try { return JSON.parse(window.sessionStorage.getItem("cloud-poc-session")); } catch { return null; } },
    set(value) { window.sessionStorage.setItem("cloud-poc-session", JSON.stringify(value)); },
    clear() { window.sessionStorage.removeItem("cloud-poc-session"); }
  };

  const text = {
    configMissing: "Нет настроек. Скопируйте config.example.js в config.js и впишите адрес проекта и публичный ключ.",
    signedOut: "Вы вышли.",
    signingIn: "Входим…",
    loadFailed: "Не удалось загрузить список записей.",
    playFailed: "Не удалось получить ссылку на аудио.",
    audioFailed: "Запись не открылась. Запрашиваем новую ссылку…",
    audioFailedFinal: "Запись не открылась. Попробуйте ещё раз позже.",
    recoverySending: "Отправляем письмо…",
    recoverySent: "Если для этого адреса есть учётная запись, письмо отправлено. Проверьте почту, в том числе папку «Спам».",
    recoveryRateLimited: "Слишком много писем за короткое время. Подождите немного (при встроенной почте Supabase примерно два письма в час) и попробуйте снова.",
    recoveryNetwork: "Не удалось связаться с Supabase. Проверьте адрес проекта в cloud-poc/config.js (он должен быть вида https://<ref>.supabase.co, не пример) и интернет, затем обновите страницу.",
    recoveryUnavailable: "Письмо отправить не удалось: почтовая служба недоступна или не разрешила отправку. Попробуйте позже и проверьте настройки почты в панели Supabase.",
    recoveryBadOrigin: "Эту страницу нельзя использовать для восстановления: адрес должен быть https или http://127.0.0.1."
  };

  const config = window.CLOUD_POC_CONFIG;
  let client = null;
  let shownRows = [];
  if (!config) {
    setStatus(text.configMissing, true);
  } else {
    try {
      client = lite.createClient({ url: config.supabaseUrl, publishableKey: config.publishableKey, store: sessionStore });
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  function setStatus(message, isError) {
    statusLine.textContent = message || "";
    statusLine.classList.toggle("error", Boolean(isError));
  }

  const minutes = (seconds) => (Number.isFinite(Number(seconds)) ? `${Math.max(1, Math.round(Number(seconds) / 60))} мин` : "");

  function describe(row) {
    const parts = [];
    if (row.lesson_number) parts.push(`Урок ${row.lesson_number}`);
    const topics = [...(row.current_topic_ids || []), ...(row.review_topic_ids || [])];
    if (topics.length) parts.push(topics.join(", "));
    const length = minutes(row.duration_sec);
    if (length) parts.push(length);
    return parts.join(" · ");
  }

  async function play(row, isRetry) {
    try {
      const signed = await client.signAudio(row.audio_path);
      player.dataset.path = row.audio_path;
      player.dataset.retried = isRetry ? "1" : "";
      player.src = signed.url;
      $("link-info").textContent = `Ссылка действует до ${new Date(signed.expiresAt).toLocaleTimeString("ru-RU")}. Ею может воспользоваться любой, у кого она есть.`;
      await player.play().catch(() => {});
      setStatus("");
    } catch (error) {
      setStatus(error.status === 401 ? text.signedOut : text.playFailed, true);
    }
  }

  function render(rows) {
    shownRows = rows;
    const list = $("episodes");
    list.replaceChildren();
    $("empty").hidden = rows.length > 0;
    for (const row of rows) {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = row.title;
      const meta = document.createElement("small");
      meta.textContent = describe(row);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Слушать";
      button.addEventListener("click", () => play(row, false));
      item.append(title, meta, button);
      list.append(item);
    }
  }

  // The player reports an error when a signed URL has expired: sign again once, then stop.
  async function onAudioError() {
    if (!player.getAttribute("src")) return;
    const path = player.dataset.path;
    const row = shownRows.find((r) => r.audio_path === path);
    if (!row) return;
    if (player.dataset.retried === "1") {
      setStatus(text.audioFailedFinal, true);
      return;
    }
    setStatus(text.audioFailed);
    await play(row, true);
  }

  async function showCatalog() {
    $("login-panel").hidden = true;
    $("catalog-panel").hidden = false;
    try {
      render(await client.listEpisodes());
    } catch (error) {
      if (error.status === 401) {
        showLogin(text.signedOut);
      } else {
        setStatus(text.loadFailed, true);
      }
    }
  }

  function showLogin(message) {
    player.removeAttribute("src");
    player.load();
    $("link-info").textContent = "";
    $("catalog-panel").hidden = true;
    $("login-panel").hidden = false;
    setStatus(message || "", false);
  }

  if (client) {
    player.addEventListener("error", onAudioError);
    $("login-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      setStatus(text.signingIn);
      try {
        await client.signIn($("email").value, $("password").value);
        $("password").value = "";
        setStatus("");
        await showCatalog();
      } catch (error) {
        $("password").value = "";
        setStatus(error.status === 400 ? "Неверная почта или пароль." : error.message, true);
      }
    });
    $("logout").addEventListener("click", async () => {
      await client.signOut();
      showLogin(text.signedOut);
    });

    // Password recovery: nothing is sent until the owner presses the button, and the link can only
    // lead back to this app's own reset page.
    $("forgot").addEventListener("click", () => {
      const form = $("recovery-form");
      form.hidden = !form.hidden;
      if (!form.hidden) {
        $("recovery-email").value = $("email").value;
        $("recovery-email").focus();
      }
    });
    $("recovery-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = $("recovery-send");
      button.disabled = true;
      setStatus(text.recoverySending);
      try {
        await client.requestRecovery($("recovery-email").value, lite.recoveryRedirectUrl(window.location.origin));
        setStatus(text.recoverySent);
        // A pause before another request: the built-in mail service allows very few messages an hour.
        setTimeout(() => { button.disabled = false; }, 60000);
      } catch (error) {
        button.disabled = false;
        if (error.code === "bad_redirect") setStatus(text.recoveryBadOrigin, true);
        else {
          const kind = lite.recoveryRequestFailure(error);
          setStatus(kind === "rate_limited" ? text.recoveryRateLimited : kind === "network" ? text.recoveryNetwork : text.recoveryUnavailable, true);
        }
      }
    });
    client.getSession().then((session) => (session ? showCatalog() : showLogin()), () => showLogin());
  }
})();
