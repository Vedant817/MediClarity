export default {
  "{src,scripts}/**/*.{js,jsx,mjs,cjs,ts,tsx}": ["eslint --fix"],
  "**/*.{js,jsx,mjs,cjs,ts,tsx,json,md,css,scss,html,yml,yaml}": ["prettier --write"],
};
