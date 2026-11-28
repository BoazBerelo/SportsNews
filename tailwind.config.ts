import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: "var(--canvas-bg)",
        surface: "var(--glass-bg)",
        "surface-elevated": "var(--glass-elevated)",
        border: "var(--glass-border)",
        skyAccent: {
          DEFAULT: "#38BDF8",
          deep: "#0284C7",
        },
        editorialPaper: "#FAF8F5",
        editorialInk: "#111315",
        gold: {
          DEFAULT: "#e6b042",
          light: "#f5c767",
          dark: "#b88523",
        },
        accent: {
          red: "#ef4444",
          emerald: "#10b981",
          blue: "#3b82f6",
        },
      },
      fontFamily: {
        sans: ["Rubik", "system-ui", "sans-serif"],
        serif: ["Playfair Display", "Georgia", "serif"],
      },
    },
  },
  plugins: [],
};
export default config;
