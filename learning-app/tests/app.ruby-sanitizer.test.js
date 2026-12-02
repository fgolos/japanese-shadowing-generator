const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const { renderSafeRubyText } = require("../scripts/transcript-core.js");

function renderToSpan(input) {
  const dom = new JSDOM("<!doctype html><html><body><span id=\"target\"></span></body></html>");
  const span = dom.window.document.getElementById("target");
  renderSafeRubyText(span, input);
  return {
    dom,
    span
  };
}

test("plain Japanese text renders as text", () => {
  const { span } = renderToSpan("今日は本を読みます。");

  assert.equal(span.textContent, "今日は本を読みます。");
  assert.equal(span.querySelector("ruby"), null);
});

test("valid ruby markup survives", () => {
  const { span } = renderToSpan("<ruby>漢字<rt>かんじ</rt></ruby>を読む");

  const ruby = span.querySelector("ruby");
  const rt = span.querySelector("rt");
  assert.ok(ruby);
  assert.ok(rt);
  assert.equal(ruby.textContent, "漢字かんじ");
  assert.equal(rt.textContent, "かんじ");
  assert.equal(span.textContent, "漢字かんじを読む");
});

test("disallowed tags and attributes are rendered safely as text", () => {
  const input = "<img src=x onerror=alert(1)>x<script>alert(1)</script><a href=javascript:alert(1) onclick=alert(1)>link</a>"
    + "<ruby onclick=alert(1)>本<rt onmouseover=alert(1)>ほん</rt></ruby>";
  const { span } = renderToSpan(input);

  assert.equal(span.querySelector("img"), null);
  assert.equal(span.querySelector("script"), null);
  assert.equal(span.querySelector("a"), null);

  const ruby = span.querySelector("ruby");
  assert.ok(ruby);
  assert.equal(ruby.hasAttributes(), false);

  const rt = span.querySelector("rt");
  assert.ok(rt);
  assert.equal(rt.hasAttributes(), false);

  assert.ok(span.textContent.includes("alert(1)"));
  assert.ok(span.textContent.includes("link"));
});

test("malformed ruby input falls back safely", () => {
  const { span } = renderToSpan("<rt>かんじ</rt><b>太字</b>");

  assert.equal(span.querySelector("ruby"), null);
  assert.equal(span.querySelector("rt"), null);
  assert.equal(span.querySelector("b"), null);
  assert.equal(span.textContent, "<rt>かんじ</rt><b>太字</b>");
});
