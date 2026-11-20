"use strict";

// Password recovery page: the target of Supabase's recovery e-mail link. The link carries a
// short-lived session in the URL fragment. This script
//   1. copies the fragment into local variables and removes it from the address bar, first thing;
//   2. checks it locally (type, issuer, expiry) and then with Supabase Auth;
//   3. asks for the new password twice and changes it with the documented authenticated call;
//   4. discards the token, ends every session, and sends the owner to the normal sign-in.
// The token lives only in a variable here: never in storage, a request URL, the page text or a log.

(function () {
  const lite = window.SupabaseLite;
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");

  // 1. Take the fragment and the query string, and clear the address bar before anything else
  //    can run or fail. The page path stays; the history entry is replaced, not added.
  const rawHash = window.location.hash;
  const rawSearch = window.location.search;
  window.history.replaceState(null, "", window.location.pathname);

  const text = {
    checking: "Проверяем ссылку…",
    missing: "Откройте эту страницу по ссылке из письма. Чтобы получить письмо, вернитесь ко входу и выберите «Забыли пароль?».",
    expired: "Ссылка устарела или уже использована. Запросите новое письмо на странице входа.",
    invalid: "Ссылка недействительна. Запросите новое письмо на странице входа.",
    configMissing: "Нет настроек. Скопируйте config.example.js в config.js и впишите адрес проекта и публичный ключ.",
    offline: "Нет связи с Supabase. Откройте ссылку из письма ещё раз (если она уже не работает, запросите новое письмо).",
    ready: "Придумайте новый пароль.",
    short: `Пароль должен быть не короче ${lite.MIN_PASSWORD_LENGTH} символов.`,
    long: "Пароль слишком длинный (не больше 72 байт).",
    mismatch: "Пароли не совпадают.",
    saving: "Меняем пароль…",
    samePassword: "Новый пароль совпадает со старым. Придумайте другой.",
    weakPassword: "Supabase счёл пароль слишком простым или известным по утечкам. Придумайте другой.",
    rateLimited: "Слишком много попыток. Подождите немного и попробуйте снова.",
    failed: "Не удалось сменить пароль. Попробуйте ещё раз.",
    done: "Пароль изменён. Временная сессия закрыта. Войдите как обычно, с новым паролем.",
    doneNoSignOut: "Пароль изменён. Закрыть временную сессию не удалось, она истечёт сама. Войдите как обычно, с новым паролем."
  };

  function setStatus(message, isError) {
    statusLine.textContent = message || "";
    statusLine.classList.toggle("error", Boolean(isError));
  }

  // The recovery token. Set once after validation; nulled the moment it is no longer needed.
  let recoveryToken = null;

  function finishWithError(message) {
    recoveryToken = null;
    $("reset-form").hidden = true;
    $("next").hidden = false;
    setStatus(message, true);
  }

  function clearFields() {
    $("new-password").value = "";
    $("confirm-password").value = "";
  }

  const config = window.CLOUD_POC_CONFIG;
  let client = null;
  if (!config) {
    setStatus(text.configMissing, true);
  } else {
    try {
      // No store given: the client keeps nothing, and the recovery calls take the token explicitly.
      client = lite.createClient({ url: config.supabaseUrl, publishableKey: config.publishableKey });
    } catch (error) {
      setStatus(error.message, true);
    }
  }

  async function start() {
    const parsed = lite.parseRecoveryFragment(rawHash, rawSearch, Date.now(), client.baseUrl);
    if (!parsed.ok) {
      finishWithError(text[parsed.reason] || text.invalid);
      return;
    }
    recoveryToken = parsed.accessToken;
    try {
      // Supabase Auth itself must recognise the token, and it must belong to the user the token names.
      const user = await client.recoveryUser(recoveryToken);
      if (user.id !== parsed.userId) throw new lite.SupabaseError("mismatch", 0, "mismatch");
    } catch (error) {
      if (error.code === "network") {
        // The fragment is already gone from the address bar, so a retry needs the link again.
        finishWithError(text.offline);
      } else {
        finishWithError(error.status === 401 || error.status === 403 ? text.expired : text.invalid);
      }
      return;
    }
    $("reset-form").hidden = false;
    setStatus(text.ready);
    $("new-password").focus();
  }

  async function submit(event) {
    event.preventDefault();
    if (!recoveryToken) return;
    const problem = lite.passwordProblem($("new-password").value, $("confirm-password").value);
    if (problem) {
      setStatus(text[problem], true);
      return;
    }
    const button = event.target.querySelector("button");
    button.disabled = true;
    setStatus(text.saving);
    try {
      await client.updatePassword(recoveryToken, $("new-password").value);
    } catch (error) {
      clearFields();
      button.disabled = false;
      const kind = lite.passwordUpdateFailure(error);
      if (kind === "expired") finishWithError(text.expired);
      else setStatus({ same_password: text.samePassword, weak_password: text.weakPassword, rate_limited: text.rateLimited }[kind] || text.failed, true);
      return;
    }
    clearFields();
    // Done with the credential: end every session (a password change does not do that by itself), drop the token.
    let signedOut = true;
    try {
      await client.signOutToken(recoveryToken, "global");
    } catch {
      signedOut = false;
    }
    recoveryToken = null;
    try { window.sessionStorage.removeItem("cloud-poc-session"); } catch { /* storage unavailable */ }
    $("reset-form").hidden = true;
    $("next").hidden = false;
    setStatus(signedOut ? text.done : text.doneNoSignOut, false);
  }

  if (client) {
    $("reset-form").addEventListener("submit", submit);
    start();
  } else {
    $("next").hidden = false;
  }
})();
