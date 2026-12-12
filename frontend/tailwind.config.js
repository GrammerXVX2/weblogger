/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "monospace"],
      },
      colors: {
        // Background layers — lighter = more surface. NEVER pure white/black text.
        bg: {
          base: "#0b0d11",
          raised: "#11141a",
          overlay: "#161a22",
          inset: "#0d1015",
        },
        border: {
          subtle: "#1d222c",
          DEFAULT: "#262c38",
          strong: "#343c4c",
        },
        text: {
          primary: "#dfe3ea",
          secondary: "#9aa3b2",
          muted: "#6b7280",
          faint: "#4b5563",
        },
        ok: "#4ade80", // 2xx
        warn: "#fbbf24", // 4xx
        err: "#f87171", // 5xx / error field
        info: "#38bdf8", // 3xx, streaming indicator
        accent: "#818cf8", // selection, active tab underline, focus ring — the ONLY decorative hue
      },
      keyframes: {
        rowIn: { from: { opacity: "0" } },
        spin90: { to: { transform: "rotate(90deg)" } },
      },
      animation: {
        rowIn: "rowIn .15s ease-out",
        spin90: "spin90 .2s ease-out",
      },
    },
  },
  plugins: [],
};
