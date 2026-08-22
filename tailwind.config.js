/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        void: {
          DEFAULT: "rgb(var(--aera-void) / <alpha-value>)",
          2: "rgb(var(--aera-void-2) / <alpha-value>)",
        },
        surface: "rgb(var(--aera-surface) / <alpha-value>)",
        glass: "var(--aera-glass-bg)",
        border: {
          DEFAULT: "var(--aera-border)",
          strong: "var(--aera-border-strong)",
        },
        ink: {
          DEFAULT: "rgb(var(--aera-ink) / <alpha-value>)",
          dim: "rgb(var(--aera-ink) / var(--aera-ink-dim-o))",
          faint: "rgb(var(--aera-ink) / var(--aera-ink-faint-o))",
        },
        accent: "#ffffff",
        // Referenced throughout ChatPanel/CommandPalette (bg-cyan, text-cyan-bright,
        // border-cyan/40, etc.) but was never registered here — every one of those
        // classes compiled to nothing, which is why the send button, chat bubbles,
        // and status text were invisible in light theme (no color = white-on-white).
        cyan: {
          DEFAULT: "#3fa9ff",
          bright: "#7ec4ff",
        },
        listening: "#e6faf4",
        thinking: "#f1ecff",
        speaking: "#eaf2ff",
        err: {
          DEFAULT: "#ff5a45",
          soft: "rgba(255,90,69,0.15)",
        },
      },
      fontFamily: {
        display: ['"Space Grotesk"', "ui-sans-serif", "sans-serif"],
        body: ['"Inter"', "ui-sans-serif", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      boxShadow: {
        glow: "0 0 24px rgba(128,128,128,0.08)",
        panel: "0 24px 80px rgba(0,0,0,0.6), 0 0 1px var(--aera-border)",
        "float-panel": "0 32px 100px rgba(0,0,0,0.7), 0 0 1px var(--aera-border), inset 0 1px 0 rgba(255,255,255,0.05)",
        card: "0 4px 24px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)",
        "card-hover": "0 8px 40px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.06)",
      },
      borderRadius: {
        "2xl": "1rem",
        "3xl": "1.25rem",
        "4xl": "1.5rem",
      },
      backdropBlur: {
        xs: "2px",
      },
      keyframes: {
        "light-sweep": {
          "0%": { transform: "translateX(-100%) skewX(-15deg)" },
          "100%": { transform: "translateX(200%) skewX(-15deg)" },
        },
        "presence-pulse": {
          "0%, 100%": { opacity: 0.4, transform: "scale(1)" },
          "50%": { opacity: 0.8, transform: "scale(1.05)" },
        },
        "glass-shimmer": {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        "waveform-draw": {
          "0%": { transform: "scaleY(0.3)" },
          "50%": { transform: "scaleY(1)" },
          "100%": { transform: "scaleY(0.3)" },
        },
        "stagger-fade-in": {
          from: { opacity: 0, transform: "translateY(8px)" },
          to: { opacity: 1, transform: "translateY(0)" },
        },
        "fade-in": {
          from: { opacity: 0, transform: "translateY(8px)" },
          to: { opacity: 1, transform: "translateY(0)" },
        },
        "fade-in-up": {
          from: { opacity: 0, transform: "translateY(16px)" },
          to: { opacity: 1, transform: "translateY(0)" },
        },
        "slide-in-right": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
        "slide-in-left": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        "scale-in": {
          from: { opacity: 0, transform: "scale(0.92)" },
          to: { opacity: 1, transform: "scale(1)" },
        },
        float: {
          "0%, 100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-6px)" },
        },
        "skeleton-shimmer": {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        "mic-pulse": {
          "0%": { transform: "scale(1)", opacity: 0.85 },
          "100%": { transform: "scale(1.6)", opacity: 0 },
        },
        "dot-breathe": {
          "0%, 100%": { opacity: 1 },
          "50%": { opacity: 0.4 },
        },
        "recording-blink": {
          "0%, 100%": { opacity: 1 },
          "50%": { opacity: 0.3 },
        },
      },
      animation: {
        "light-sweep": "light-sweep 1.2s ease-out forwards",
        "presence-pulse": "presence-pulse 2s ease-in-out infinite",
        "glass-shimmer": "glass-shimmer 2s linear infinite",
        "waveform-draw": "waveform-draw 1.2s ease-in-out infinite",
        "stagger-fade-in": "stagger-fade-in 0.4s cubic-bezier(.16,1,.3,1) both",
        "fade-in": "fade-in 0.4s cubic-bezier(.16,1,.3,1) both",
        "fade-in-up": "fade-in-up 0.5s cubic-bezier(.16,1,.3,1) both",
        "slide-in-right": "slide-in-right 0.35s cubic-bezier(.16,1,.3,1) both",
        "slide-in-left": "slide-in-left 0.35s cubic-bezier(.16,1,.3,1) both",
        "scale-in": "scale-in 0.3s cubic-bezier(.16,1,.3,1) both",
        float: "float 3s ease-in-out infinite",
        "skeleton-shimmer": "skeleton-shimmer 1.8s linear infinite",
        "mic-pulse": "mic-pulse 1.4s ease-out infinite",
        "dot-breathe": "dot-breathe 1.6s ease-in-out infinite",
        "recording-blink": "recording-blink 1s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
