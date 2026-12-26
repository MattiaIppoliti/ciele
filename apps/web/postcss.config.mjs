import { fileURLToPath } from "node:url";

const config = {
  plugins: {
    "@tailwindcss/postcss": {},
    // An absolute path: Turbopack does not resolve a relative one from here.
    [fileURLToPath(new URL("./postcss-reduce-motion.mjs", import.meta.url))]: {},
  },
};

export default config;
