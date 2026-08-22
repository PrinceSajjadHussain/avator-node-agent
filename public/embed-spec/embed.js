/**
 * AERA Embed Loader — drop this on any website.
 *
 *   <script src="https://your-domain.com/embed.js" data-aera-key="pk_live_xxx" async></script>
 *
 * Creates a fixed-position iframe pointing at /widget (a minimal route that
 * renders only <FloatingWidget/> + <BottomDock/>, not the full app), and
 * exposes window.AERA for host-page control via postMessage.
 */
(function () {
  var CURRENT = document.currentScript;
  var KEY = CURRENT.getAttribute("data-aera-key");
  var ORIGIN = new URL(CURRENT.src).origin;
  var POSITION = CURRENT.getAttribute("data-position") || "bottom-right"; // bottom-right | bottom-left
  var PERSONA = CURRENT.getAttribute("data-persona") || "companion";
  var LANG = CURRENT.getAttribute("data-lang") || "en-US";

  if (!KEY) {
    console.error("[AERA] Missing data-aera-key attribute on the embed script tag.");
    return;
  }

  var iframe = document.createElement("iframe");
  iframe.src =
    ORIGIN +
    "/widget?key=" +
    encodeURIComponent(KEY) +
    "&persona=" +
    encodeURIComponent(PERSONA) +
    "&lang=" +
    encodeURIComponent(LANG) +
    "&origin=" +
    encodeURIComponent(window.location.origin);
  iframe.title = "AERA assistant";
  iframe.allow = "microphone; autoplay";
  iframe.style.cssText = [
    "position:fixed",
    "bottom:16px",
    (POSITION === "bottom-left" ? "left:16px" : "right:16px"),
    "width:280px",
    "height:420px",
    "border:0",
    "z-index:2147483000",
    "background:transparent",
    "color-scheme:normal",
  ].join(";");
  iframe.setAttribute("data-aera-frame", "true");
  document.body.appendChild(iframe);

  // ---- Host-page API, proxied to the iframe via postMessage ----
  var ready = false;
  var queue = [];
  function send(type, payload) {
    var msg = { source: "aera-host", type: type, payload: payload || {} };
    if (!ready) { queue.push(msg); return; }
    iframe.contentWindow.postMessage(msg, ORIGIN);
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== ORIGIN || !e.data || e.data.source !== "aera-widget") return;
    if (e.data.type === "ready") {
      ready = true;
      queue.forEach(function (m) { iframe.contentWindow.postMessage(m, ORIGIN); });
      queue = [];
    }
    if (e.data.type === "resize") {
      iframe.style.height = e.data.payload.height + "px";
    }
    // Re-emit widget events to the host page as CustomEvents so the host
    // site's own JS can react (e.g. analytics, CRM handoff).
    if (e.data.type === "event") {
      window.dispatchEvent(new CustomEvent("aera:" + e.data.payload.name, { detail: e.data.payload.detail }));
    }
  });

  window.AERA = {
    open: function () { send("open"); },
    close: function () { send("close"); },
    sendMessage: function (text) { send("sendMessage", { text: text }); },
    setPersona: function (persona) { send("setPersona", { persona: persona }); },
    setUser: function (user) { send("setUser", { user: user }); }, // { name, id, ... } for personalization
    destroy: function () { iframe.remove(); window.AERA = undefined; },
  };
})();
