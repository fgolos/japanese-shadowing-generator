"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { create } = require("../app/cloud-account-dialog");

function makeDialog(login) {
  const dom = new JSDOM("<div id=\"app\"><button id=\"open\">Войти</button></div><main id=\"main\" tabindex=\"-1\"></main>", {
    pretendToBeVisual: true
  });
  const opener = dom.window.document.getElementById("open");
  const cloud = {
    state: { message: "" },
    config: () => ({ configured: true }),
    load: async () => {},
    signedIn: () => false,
    login
  };
  const dialog = create({ cloud, doc: dom.window.document });
  return { dom, dialog, opener };
}

async function submit(dom) {
  const form = dom.window.document.getElementById("cloudLoginForm");
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise(resolve => setImmediate(resolve));
}

test("owner login remembers for 30 days by default and restores focus", async () => {
  const calls = [];
  const { dom, dialog, opener } = makeDialog(async (password, remember) => calls.push([password, remember]));
  await dialog.open(opener);

  assert.equal(dom.window.document.getElementById("cloudLoginRemember").checked, true);
  assert.equal(dom.window.document.getElementById("app").hasAttribute("inert"), true);
  dom.window.document.getElementById("cloudLoginPassword").value = "not-persisted";
  await submit(dom);

  assert.deepEqual(calls, [["not-persisted", true]]);
  assert.equal(dom.window.document.querySelector(".cloud-login-overlay"), null);
  assert.equal(dom.window.document.getElementById("app").hasAttribute("inert"), false);
  assert.equal(dom.window.document.activeElement, opener);
});

test("temporary login is not remembered and a failed login is shown without retaining the password", async () => {
  const calls = [];
  const { dom, dialog, opener } = makeDialog(async (password, remember) => {
    calls.push([password, remember]);
    throw { userMessage: "Вход временно недоступен." };
  });
  await dialog.open(opener);
  dom.window.document.getElementById("cloudLoginRemember").checked = false;
  dom.window.document.getElementById("cloudLoginPassword").value = "temporary";
  await submit(dom);

  assert.deepEqual(calls, [["temporary", false]]);
  assert.equal(dom.window.document.getElementById("cloudLoginPassword").value, "");
  assert.equal(dom.window.document.querySelector('[role="alert"]').textContent, "Вход временно недоступен.");
  assert.equal(dom.window.document.getElementById("app").hasAttribute("inert"), true);
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(dom.window.document.querySelector(".cloud-login-overlay"), null);
  assert.equal(dom.window.document.activeElement, opener);
});
