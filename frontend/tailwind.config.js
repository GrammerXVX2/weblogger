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
        // Фон — тёплый графит, слои заметно различаются. Текста чисто чёрного/белого нет.
        bg: {
          base: "#101318",
          raised: "#161a21",
          overlay: "#1c212b",
          inset: "#12161c",
        },
        border: {
          subtle: "#232936",
          DEFAULT: "#2e3543",
          strong: "#3e4757",
        },
        text: {
          primary: "#e8ebf1",
          secondary: "#a8b0bf",
          muted: "#7d8595",
          faint: "#5d6575",
        },
        ok: "#34d399", // 2xx — мягче неонового
        warn: "#fbbf24", // 4xx
        err: "#f87171", // 5xx / error field
        info: "#60c5f1", // 3xx, стрим
        accent: "#8b9cf5", // выделение, активная вкладка, фокус — единственный декоративный тон
      },
      borderRadius: {
        // Чуть мягче квадрата, но не «пилюли»: 6/8/10px вместо 4/6.
        DEFAULT: "6px",
        md: "8px",
        lg: "10px",
      },
      keyframes: {
        rowIn: { from: { opacity: "0" } },
        spin90: { to: { transform: "rotate(90deg)" } },
      },
      animation: {
        rowIn: "rowIn .18s ease-out",
        spin90: "spin90 .2s ease-out",
      },
    },
  },
  plugins: [],
};
