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
        ink: {
          950: "#07080c",
          900: "#0a0b10",
          850: "#0e1016",
          800: "#12141c",
          700: "#1a1d27",
        },
        accent: { DEFAULT: "#7c5cff", soft: "#9d82ff", glow: "#a78bff" },
        cyan2: "#22d3ee",
        ok: "#34d399",
        info: "#38bdf8",
        warn: "#fbbf24",
        err: "#f87171",
      },
      boxShadow: {
        glow: "0 8px 40px -8px rgba(124,92,255,.55)",
        card: "0 1px 0 0 rgba(255,255,255,.04) inset, 0 18px 40px -24px rgba(0,0,0,.8)",
      },
      backgroundImage: {
        "brand-grad": "linear-gradient(135deg,#7c5cff,#22d3ee)",
      },
      keyframes: {
        slidein: {
          "0%": { opacity: "0", transform: "translateY(-10px) scale(.99)" },
          "100%": { opacity: "1", transform: "none" },
        },
        flash: { "0%": { opacity: ".7" }, "100%": { opacity: "0" } },
        shimmer: { "100%": { transform: "translateX(100%)" } },
      },
      animation: {
        slidein: "slidein .4s cubic-bezier(.2,.8,.2,1)",
        flash: "flash 1.1s ease-out forwards",
      },
    },
  },
  plugins: [],
};
