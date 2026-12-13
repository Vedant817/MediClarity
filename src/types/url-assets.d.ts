// Static asset `?url` imports (webpack/vite style): the import resolves to
// the emitted asset URL string. Used for the pdf.js worker in the report
// viewer's source-highlight canvas (F-SU-30).
declare module "*.mjs?url" {
  const src: string;
  export default src;
}
declare module "*.js?url" {
  const src: string;
  export default src;
}
