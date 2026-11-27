/* Demosidan: visar chatten för den kund som anges i adressen, till exempel /?kund=sandside */
(() => {
  "use strict";
  const kund = (new URLSearchParams(location.search).get("kund") || "").toLowerCase();
  const show = (id) => (document.getElementById(id).hidden = false);

  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(kund)) {
    show("saknas");
    return;
  }

  fetch("/api/k/" + kund + "/status")
    .then((response) => (response.ok ? response.json() : null))
    .then((settings) => {
      if (!settings) {
        document.getElementById("saknas-text").textContent = "Det finns ingen chatt med den adressen. Kontrollera länken.";
        show("saknas");
        return;
      }
      document.title = "Demo: chattassistent för " + settings.name;
      document.getElementById("namn").textContent = settings.name;
      if (settings.colors && /^#[0-9a-f]{3,6}$/i.test(settings.colors.primary)) document.documentElement.style.setProperty("--primary", settings.colors.primary);
      if (settings.colors && /^#[0-9a-f]{3,6}$/i.test(settings.colors.accent)) document.documentElement.style.setProperty("--accent", settings.colors.accent);
      const list = document.getElementById("forslag");
      for (const text of settings.suggestions || []) {
        const item = document.createElement("li");
        item.textContent = text;
        list.append(item);
      }
      if (list.children.length) show("forslag-kort");
      show("demo");

      const script = document.createElement("script");
      script.src = "/widget.js?kund=" + encodeURIComponent(kund);
      document.body.append(script);
    })
    .catch(() => show("saknas"));
})();
