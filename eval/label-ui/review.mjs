import { open, writeFile, realpath } from "node:fs/promises";
import { readRawEnv } from "../../src/lib/env.ts";
import { dirname, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { deidentify } from "../tools/deidentify.ts";

function outside(root, path) {
  const delta = relative(root, path);
  return isAbsolute(delta) || /^\.\.(?:[\\/]|$)/.test(delta);
}
async function read(path, limit) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error();
    const buffer = Buffer.alloc(stat.size);
    const result = await file.read(buffer);
    if (result.bytesRead !== stat.size) throw new Error();
    return buffer;
  } finally {
    await file.close();
  }
}
const escape = (text) =>
  String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
export async function generate(image, manifest, folder) {
  if (readRawEnv("NODE_ENV") !== "development") throw new Error("Development only");
  const dir = await realpath(folder);
  const root = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
  if (!outside(root, dir)) throw new Error("Choose an external folder");
  const page = await deidentify(
    await read(image, 16 * 1024 * 1024),
    JSON.parse((await read(manifest, 2 * 1024 * 1024)).toString()),
  );
  if (!page.rows.length) throw new Error("No approved rows");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local measurement review</title>
<style>
*{box-sizing:border-box}body{font:16px/1.5 system-ui;background:#f5f6f3;color:#143734;margin:3% auto;padding:0 18px;max-width:1280px}
h1{font-size:28px;margin:8px 0}small{font-weight:bold;letter-spacing:.12em;color:#246b60}
main{display:grid;grid-template-columns:1fr 1fr;gap:24px}img{width:100%;max-height:80vh;object-fit:contain;object-position:top}
fieldset{border:1px solid #becac6;background:white;border-radius:10px;display:grid;grid-template-columns:1fr 1fr;gap:12px;min-width:0;margin:0 0 18px;padding:16px}
legend{font-weight:700}label{min-width:0}input,select,textarea,button{font:inherit;padding:8px;border:1px solid #758e88;border-radius:6px;width:100%;color:inherit}input[type=checkbox]{width:auto}button{margin:14px 0;background:#086456;color:white;cursor:pointer}button:disabled{opacity:.5}textarea{height:190px}section{min-width:0}@media(max-width:760px){main{display:block}}
</style>
<small>MEDICLARITY &nbsp; / &nbsp; LOCAL EVALUATION</small><h1>Review measurements</h1>
<p>Check every visible area for identifiers. If any remain, close this page and redo the masks. Copy only printed values. Leave missing fields empty.</p>
<main><section><img alt="Masked source page" src="data:image/png;base64,${page.png.toString("base64")}"></section>
<section><form autocomplete="off">
${page.rows
  .map(
    (r, i) => `<fieldset><legend>Row ${i + 1}</legend>
<label>Printed test<input name="test" required readonly value="${escape(r.test)}"></label>
<label>Printed value<input name="value" required type="number" step="any" value="${escape(r.value)}"></label>
<label>Printed unit<input name="unit" maxlength="30" value="${escape(r.unit ?? "")}"></label>
<label>Printed flag<select name="flag"><option>unknown</option><option>low</option><option>normal</option><option>high</option></select></label>
<label>Printed minimum<input type="number" step="any" name="refMin"></label>
<label>Printed maximum<input type="number" step="any" name="refMax"></label>
<label><input type="checkbox" name="omit"> Exclude row</label></fieldset>`,
  )
  .join("")}
<label><input id="verified" type="checkbox" required> I checked the image and entries for identifiers and accuracy.</label>
<button disabled>Prepare label JSON</button></form>
<textarea hidden readonly aria-label="Reviewed JSON"></textarea></section></main>
<script>
const form=document.querySelector("form"),output=document.querySelector("textarea"),check=document.querySelector("#verified"),button=document.querySelector("button");
form.oninput=e=>{
output.hidden=true;output.value="";
if(e.target!==check)check.checked=false;
button.disabled=!check.checked;
};
form.onsubmit=e=>{
e.preventDefault();
if(!check.checked)return;
const analytes=[];
for(const group of document.querySelectorAll("fieldset")){
const f=group.elements;
if(f.omit.checked)continue;
const n=k=>f[k].value===""?null:Number(f[k].value);
analytes.push({test:f.test.value,value:n("value"),unit:f.unit.value.trim()||null,flag:f.flag.value,refMin:n("refMin"),refMax:n("refMax")});
}
output.value=JSON.stringify({ageBand:${JSON.stringify(page.ageBand)},ground_truth:{analytes}},null,2);
output.hidden=false;output.focus();output.select();
};
</script></html>`;
  await writeFile(resolve(dir, "review.html"), html, { flag: "wx", mode: 0o600 });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 5) throw new Error();
    await generate(...process.argv.slice(2));
    console.log("Created review.html. Inspect locally before using any labels.");
  } catch {
    console.error(
      "Review failed. Check development mode, page, approved regions, and empty external output folder.",
    );
    process.exitCode = 1;
  }
}
