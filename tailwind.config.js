/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        void: {
          DEFAULT: "#050507",
          2: "#0a0c12",
        },
        ink: {
          DEFAULT: "#f4f3ef",
          dim: "rgba(244,243,239,0.62)",
          faint: "rgba(244,243,239,0.38)",
        },
        cyan: {
          DEFAULT: "#6ea8ff",
          bright: "#a9ccff",
        },
        listening: "#39e0c8",
        thinking: "#b98bff",
        err: "#ff6a45",
        line: "rgba(255,255,255,0.08)",
        "line-strong": "rgba(255,255,255,0.16)",
      },
      fontFamily: {
        display: ['"Space Grotesk"', "ui-sans-serif", "sans-serif"],
        body: ['"Inter"', "ui-sans-serif", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      boxShadow: {
        glow: "0 0 22px rgba(110,168,255,0.35)",
        panel: "0 20px 60px rgba(0,0,0,0.55)",
        "float-panel": "0 24px 70px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.06)",
      },
      keyframes: {
        grain: {
          "0%": { transform: "translate(0,0)" },
          "33%": { transform: "translate(-3%,2%)" },
          "66%": { transform: "translate(2%,-3%)" },
          "100%": { transform: "translate(0,0)" },
        },
        "particle-drift": {
          from: { opacity: 0.35 },
          to: { opacity: 0.9 },
        },
        scan: {
          "0%": { top: "6%", opacity: 0 },
          "8%": { opacity: 0.85 },
          "50%": { opacity: 0.5 },
          "92%": { opacity: 0.85 },
          "100%": { top: "94%", opacity: 0 },
        },
        "dot-breathe": {
          "0%, 100%": { opacity: 1 },
          "50%": { opacity: 0.45 },
        },
        "mic-pulse": {
          "0%": { transform: "scale(1)", opacity: 0.9 },
          "100%": { transform: "scale(1.5)", opacity: 0 },
        },
        "pulse-ring": {
          "0%": { transform: "scale(0.95)", boxShadow: "0 0 0 0 rgba(110,168,255,0.5)" },
          "70%": { transform: "scale(1)", boxShadow: "0 0 0 10px rgba(110,168,255,0)" },
          "100%": { transform: "scale(0.95)", boxShadow: "0 0 0 0 rgba(110,168,255,0)" },
        },
        "skeleton-shimmer": {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        "fade-in": {
          from: { opacity: 0, transform: "translateY(6px)" },
          to: { opacity: 1, transform: "translateY(0)" },
        },
        "slide-in-right": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
      },
      animation: {
        grain: "grain 0.8s steps(3) infinite",
        "particle-drift": "particle-drift 5s ease-in-out infinite alternate",
        scan: "scan 3.2s ease-in-out infinite",
        "dot-breathe": "dot-breathe 1.6s ease-in-out infinite",
        "mic-pulse": "mic-pulse 1.4s ease-out infinite",
        "skeleton-shimmer": "skeleton-shimmer 1.8s linear infinite",
        "fade-in": "fade-in 0.35s ease both",
        "slide-in-right": "slide-in-right 0.32s cubic-bezier(.16,1,.3,1) both",
      },
    },
  },
  plugins: [],
};
