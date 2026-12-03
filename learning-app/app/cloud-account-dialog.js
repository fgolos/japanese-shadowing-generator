"use strict";

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CloudAccountDialog = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (character) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character];
    });
  }

  function create({ cloud, doc }) {
    let overlay = null;
    let opener = null;
    let working = false;
    let message = "";
    let appRoot = null;
    let oldInert = null;
    let oldAriaHidden = null;

    function focusable() {
      return Array.from(overlay.querySelectorAll("button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"));
    }

    function close() {
      if (!overlay || working) return;
      doc.removeEventListener("keydown", onKey, true);
      overlay.remove();
      overlay = null;
      if (appRoot) {
        if (oldInert === null) appRoot.removeAttribute("inert");
        else appRoot.setAttribute("inert", oldInert);
        if (oldAriaHidden === null) appRoot.removeAttribute("aria-hidden");
        else appRoot.setAttribute("aria-hidden", oldAriaHidden);
      }
      const target = opener && opener.isConnected ? opener : doc.getElementById("main");
      opener = null;
      if (target && typeof target.focus === "function") target.focus();
    }

    function onKey(event) {
      if (!overlay) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function render() {
      if (!overlay) return;
      const configured = Boolean(cloud.config() && cloud.config().configured);
      overlay.innerHTML = "<section class=\"cloud-login-dialog\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"cloudLoginTitle\" aria-describedby=\"cloudLoginDescription\">"
        + "<h2 id=\"cloudLoginTitle\">Войти в облако</h2>"
        + "<p id=\"cloudLoginDescription\">Вход нужен для работы с облачной библиотекой. Пароль не сохраняется.</p>"
        + (message ? "<p class=\"cloud-login-message\" role=\"alert\">" + escapeHtml(message) + "</p>" : "")
        + (!configured
          ? "<p class=\"cloud-login-message\" role=\"status\">Облачное подключение не настроено. Проверьте конфигурацию приложения.</p>"
          : "<form id=\"cloudLoginForm\">"
            + "<label for=\"cloudLoginPassword\">Пароль владельца</label>"
            + "<input id=\"cloudLoginPassword\" name=\"password\" type=\"password\" autocomplete=\"current-password\" required>"
            + "<label class=\"cloud-login-remember\"><input id=\"cloudLoginRemember\" type=\"checkbox\" checked> Запомнить вход на 30 дней</label>"
            + "<div class=\"cloud-login-actions\"><button class=\"btn btn-primary\" type=\"submit\"" + (working ? " disabled" : "") + ">"
            + (working ? "Входим…" : "Войти") + "</button>"
            + "</div></form>")
        + "<button class=\"btn btn-quiet\" type=\"button\" data-cloud-login-close" + (working ? " disabled" : "") + ">Отмена</button>"
        + "</section>";
      const form = overlay.querySelector("#cloudLoginForm");
      if (form) {
        form.addEventListener("submit", submit);
        const password = overlay.querySelector("#cloudLoginPassword");
        if (password) password.focus();
      } else {
        const button = overlay.querySelector("[data-cloud-login-close]");
        if (button) button.focus();
      }
      const cancel = overlay.querySelector("[data-cloud-login-close]");
      if (cancel) cancel.addEventListener("click", close);
    }

    async function submit(event) {
      event.preventDefault();
      const password = overlay.querySelector("#cloudLoginPassword");
      const remember = overlay.querySelector("#cloudLoginRemember");
      const value = password ? password.value : "";
      if (password) password.value = "";
      if (!value) {
        message = "Введите пароль.";
        render();
        return;
      }
      working = true;
      message = "";
      render();
      try {
        await cloud.login(value, !remember || remember.checked);
        working = false;
        close();
      } catch (error) {
        working = false;
        message = error && error.userMessage ? error.userMessage : "Не удалось войти в облако.";
        render();
      } finally {
        working = false;
      }
    }

    async function open(button) {
      if (overlay) return;
      await cloud.load();
      if (cloud.signedIn()) return;
      opener = button;
      appRoot = doc.getElementById("app");
      oldInert = appRoot && appRoot.hasAttribute("inert") ? appRoot.getAttribute("inert") : null;
      oldAriaHidden = appRoot && appRoot.hasAttribute("aria-hidden") ? appRoot.getAttribute("aria-hidden") : null;
      if (appRoot) {
        appRoot.setAttribute("inert", "");
        appRoot.setAttribute("aria-hidden", "true");
      }
      overlay = doc.createElement("div");
      overlay.className = "cloud-login-overlay";
      overlay.addEventListener("click", function (event) {
        if (event.target === overlay) close();
      });
      doc.body.appendChild(overlay);
      doc.addEventListener("keydown", onKey, true);
      message = cloud.state.message || "";
      render();
    }

    return { open };
  }

  return { create };
});
