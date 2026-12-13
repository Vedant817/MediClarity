// pdf.js client worker: emitted as a static asset (webpack rule in
// next.config.ts, asset/resource for pdf.worker.mjs), so the default
// import is the asset URL string at runtime.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  const src: string;
  export default src;
}
