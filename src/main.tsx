import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";

const isEmbedWidget = window.location.pathname.replace(/\/+$/, "") === "/widget";

if (isEmbedWidget) {
  // The embed iframe should blend into the host page (round bubble, then a
  // floating panel) rather than showing the app's opaque void background.
  document.body.classList.remove("bg-void");
  document.body.style.background = "transparent";
}

// Lazy + dynamic import per route: the embed widget (used inside a
// third-party site's iframe) never pulls in the full 3D-avatar app bundle,
// and vice versa — each is its own chunk, loaded only when needed.
const App = lazy(() => import("./App"));
const EmbedWidget = lazy(() => import("./EmbedWidget").then((m) => ({ default: m.EmbedWidget })));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>{isEmbedWidget ? <EmbedWidget /> : <App />}</Suspense>
  </StrictMode>
);
