"use strict";

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EpisodeCover = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const PALETTES = Object.freeze([
    ["#f3d9b1", "#e58d68", "#355c70", "#f7f0df"],
    ["#d7e5d3", "#e3a65c", "#496e64", "#f6efdb"],
    ["#d7dff0", "#d78272", "#405778", "#f5eddf"],
    ["#ead8e9", "#d89169", "#655779", "#f7edd9"]
  ]);

  function hash(value) {
    let result = 2166136261;
    for (const char of String(value || "")) {
      result ^= char.charCodeAt(0);
      result = Math.imul(result, 16777619);
    }
    return result >>> 0;
  }

  function sceneFor(record) {
    const title = String(record && record.title || "").toLowerCase();
    if (/вокзал|станци|поезд|электрич|метро|train|station|駅/.test(title)) return "station";
    if (/готов|приготов|кухн|рецепт|cook|kitchen|料理|キッチン|台所/.test(title)) return "kitchen";
    if (/магазин|покуп|рынок|shopping|market|買い物/.test(title)) return "market";
    if (/カフェ|喫茶|кофей|кафе|restaurant|ресторан|レストラン|cafe|coffee shop/.test(title)) return "cafe";
    if (/парк|park|公園/.test(title)) return "park";
    if (/дожд|погод|зонт|rain|weather|雨/.test(title)) return "rain";
    if (/телефон|звонок|phone|call|電話/.test(title)) return "phone";
    if (/выходн|прогул|пикник|отдых|суббот|воскрес|weekend/.test(title)) return "park";
    if (/разговор|встретим|встреч|обед|ужин|meeting/.test(title)) return "conversation";

    const goal = String(record && (record.goal || record.intent || record.format) || "").toLowerCase();
    if (/grammar|граммат|урок/.test(goal)) return "study";
    if (/shadow|повтор|тень/.test(goal)) return "mountain";
    if (/speak|говор|dialogue|dialog|диалог|conversation/.test(goal)) return "conversation";
    return "city";
  }

  function illustration(scene, colors) {
    const [sky, accent, dark, light] = colors;
    const scenes = {
      cafe: `<rect x="226" y="188" width="214" height="170" rx="8" fill="${light}"/><path d="M206 188h254l-20-42H226z" fill="${accent}"/><path d="M236 210h72v68h-72zM323 210h105v68H323z" fill="${sky}"/><path d="M250 278v80m85-80v80m76-80v80" stroke="${dark}" stroke-width="8"/><path d="M42 390h430" stroke="${dark}" stroke-width="8" stroke-linecap="round"/><circle cx="150" cy="251" r="28" fill="${accent}"/><path d="M112 350q2-62 38-62t38 62" fill="${dark}"/><circle cx="365" cy="250" r="28" fill="${sky}"/><path d="M327 350q2-62 38-62t38 62" fill="${dark}"/><path d="M205 337h112l-16 20h-82z" fill="${accent}"/><path d="M257 310h18v27h-18z" fill="${light}"/><path d="M266 298v12" stroke="${dark}" stroke-width="4"/>`,
      conversation: `<path d="M0 390h480v90H0z" fill="${sky}"/><path d="M48 174q0-45 54-45h102q50 0 50 45v53q0 44-50 44h-42l-37 33v-33h-23q-54 0-54-44z" fill="${light}"/><path d="M228 236q0-42 47-42h111q48 0 48 42v48q0 42-48 42h-25l-30 27v-27h-56q-47 0-47-42z" fill="${accent}"/><circle cx="111" cy="202" r="11" fill="${dark}"/><circle cx="151" cy="202" r="11" fill="${dark}"/><circle cx="191" cy="202" r="11" fill="${dark}"/><circle cx="289" cy="263" r="10" fill="${light}"/><circle cx="330" cy="263" r="10" fill="${light}"/><circle cx="371" cy="263" r="10" fill="${light}"/><circle cx="140" cy="368" r="39" fill="${accent}"/><path d="M68 480q3-100 72-100t72 100m63 0q3-100 72-100t72 100" fill="${dark}"/><circle cx="347" cy="368" r="39" fill="${light}"/>`,
      kitchen: `<rect x="44" y="78" width="392" height="342" rx="18" fill="${light}"/><rect x="78" y="112" width="130" height="118" rx="8" fill="${sky}"/><path d="M143 112v118m-65-59h130" stroke="${dark}" stroke-width="7"/><path d="M58 260h364v22H58z" fill="${dark}"/><rect x="72" y="282" width="336" height="112" rx="8" fill="${accent}"/><path d="M184 282v112m112-112v112" stroke="${dark}" stroke-width="7"/><circle cx="169" cy="337" r="5" fill="${dark}"/><circle cx="282" cy="337" r="5" fill="${dark}"/><rect x="236" y="212" width="132" height="70" rx="8" fill="${sky}" stroke="${dark}" stroke-width="7"/><path d="M248 218h108m-82-37v30m52-30v30" stroke="${dark}" stroke-width="7" stroke-linecap="round"/><path d="M267 205q-8-18 4-30m30 30q-8-18 4-30" fill="none" stroke="${light}" stroke-width="7" stroke-linecap="round"/><path d="M215 480V420m50 60V420m50 60V420" stroke="${dark}" stroke-width="9"/>`,
      phone: `<rect x="146" y="42" width="188" height="396" rx="34" fill="${dark}"/><rect x="160" y="78" width="160" height="310" rx="18" fill="${light}"/><path d="M204 105h72" stroke="${sky}" stroke-width="9" stroke-linecap="round"/><circle cx="240" cy="350" r="25" fill="${accent}"/><path d="M207 226q33-44 66 0m-93-28q60-76 120 0m-153-28q93-111 186 0" fill="none" stroke="${sky}" stroke-width="10" stroke-linecap="round"/><path d="M214 254h52m-26-26v52" stroke="${dark}" stroke-width="9" stroke-linecap="round"/>`,
      park: `<circle cx="385" cy="100" r="42" fill="${light}"/><path d="M0 316q120-70 240 0t240 0v164H0z" fill="${dark}"/><path d="M0 370q105-46 205 0t275-2v112H0z" fill="${accent}"/><path d="M65 300h16v102H65zM48 282q-6-44 25-66 32 22 26 66z" fill="${dark}"/><path d="M408 298h14v96h-14zM389 280q-5-40 26-61 30 20 24 61z" fill="${dark}"/><path d="M120 374q44-45 87 0m-50 0v51m112-61q38-38 76 0m-38 0v61" fill="none" stroke="${light}" stroke-width="10" stroke-linecap="round"/><path d="M0 432h480" stroke="${light}" stroke-width="8"/>`,
      station: `<rect x="70" y="153" width="340" height="210" rx="20" fill="${light}"/><path d="M48 166l192-95 192 95z" fill="${accent}"/><path d="M110 190h72v92h-72zM205 190h72v92h-72zM300 190h72v92h-72z" fill="${sky}"/><path d="M0 382h480m0 22H0" stroke="${dark}" stroke-width="10"/><path d="M40 435h400" stroke="${accent}" stroke-width="7" stroke-dasharray="14 14"/><circle cx="144" cy="363" r="18" fill="${dark}"/><circle cx="334" cy="363" r="18" fill="${dark}"/><path d="M113 337h248l-18 33H132z" fill="${dark}"/>`,
      market: `<path d="M62 192h356v218H62z" fill="${light}"/><path d="M42 196l35-75h326l35 75z" fill="${accent}"/><path d="M78 196v-58h64v58m18 0v-58h64v58m18 0v-58h64v58m18 0v-58h64v58" fill="${sky}"/><path d="M98 254h120v110H98zM246 254h142v44H246z" fill="${sky}"/><path d="M246 318h142v46H246z" fill="${accent}"/><circle cx="138" cy="309" r="20" fill="${accent}"/><circle cx="179" cy="309" r="20" fill="${dark}"/><path d="M62 410h356" stroke="${dark}" stroke-width="12"/>`,
      rain: `<path d="M0 322q115-68 240 0t240 0v158H0z" fill="${dark}"/><path d="M111 240q0-60 63-60 24-60 85-24 65-10 67 52 47 7 47 51H111z" fill="${light}"/><path d="M161 291l-19 48m84-48-19 48m84-48-19 48m84-48-19 48" stroke="${sky}" stroke-width="12" stroke-linecap="round"/><path d="M96 425h286" stroke="${accent}" stroke-width="10" stroke-linecap="round"/><path d="M240 368v68m0-68q48 4 70 39m-70-39q-47 4-70 39" fill="none" stroke="${light}" stroke-width="9" stroke-linecap="round"/>`,
      study: `<rect x="62" y="88" width="356" height="280" rx="18" fill="${light}"/><path d="M91 125h298v189H91z" fill="${sky}"/><path d="M126 265l62-72 47 42 57-73 63 103" fill="none" stroke="${dark}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="M111 396h258m-192-28v28m126-28v28" stroke="${dark}" stroke-width="12" stroke-linecap="round"/><path d="M104 434h272v28H104z" fill="${accent}"/><path d="M142 434v-53h66v53m66 0v-53h66v53" fill="${light}"/>`,
      mountain: `<circle cx="365" cy="108" r="43" fill="${light}"/><path d="M30 390l137-218 128 218z" fill="${dark}"/><path d="M173 172l-43 69 44-15 35 23z" fill="${light}"/><path d="M185 390l135-250 159 250z" fill="${accent}"/><path d="M320 140l-44 84 46-19 40 27z" fill="${light}"/><path d="M0 390h480v90H0z" fill="${sky}"/><path d="M0 423q70-28 140 0t140 0 200 0" fill="none" stroke="${light}" stroke-width="10"/>`,
      city: `<path d="M54 382V184h92v198m22 0V123h114v259m25 0V214h115v168M35 382h410" fill="${light}" stroke="${dark}" stroke-width="10" stroke-linejoin="round"/><path d="M76 216h25m-25 43h25m-25 43h25m106-146h25m-25 46h25m-25 46h25m75 0h25m-25 43h25" stroke="${sky}" stroke-width="13" stroke-linecap="round"/><circle cx="366" cy="106" r="39" fill="${accent}"/><path d="M0 408h480" stroke="${dark}" stroke-width="10"/><path d="M84 433h312" stroke="${accent}" stroke-width="8" stroke-linecap="round"/>`
    };
    return scenes[scene] || scenes.city;
  }

  function dataUrl(record) {
    const scene = sceneFor(record);
    const colors = PALETTES[hash(record && record.id) % PALETTES.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480"><rect width="480" height="480" rx="40" fill="${colors[0]}"/><circle cx="76" cy="82" r="34" fill="${colors[3]}" opacity=".8"/><path d="M28 144q112-52 220 0t204 0v290H28z" fill="${colors[3]}" opacity=".38"/>${illustration(scene, colors)}<path d="M28 28h424v424H28z" fill="none" stroke="${colors[2]}" stroke-opacity=".14" stroke-width="4" rx="32"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function markUnavailable(image) {
    image.removeAttribute("src");
    image.classList.add("is-unavailable");
  }

  return { sceneFor, dataUrl, markUnavailable };
});
