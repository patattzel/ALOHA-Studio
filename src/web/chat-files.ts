/// <reference types="vite/client" />
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { checkFiles, validName, fileLimits, type ChatFile } from "../shared/chat-files.js";

type Item = {file:ChatFile; size:number; detail:string};
let items: Item[] = [];
let preparing = false;
let error = "";
let changed = () => {};

function canvasFor(width:number,height:number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1,Math.round(width));
  canvas.height = Math.max(1,Math.round(height));
  return canvas;
}
function jpeg(canvas:HTMLCanvasElement) {
  const data = canvas.toDataURL("image/jpeg",.81).split(",")[1];
  canvas.width = 0;
  if (!data) throw Error("Could not read this image.");
  return data;
}

async function pdfFile(file: File):Promise<Item> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({data:await file.arrayBuffer(), maxImageSize:16_000_000, useWasm:false});
  try {
    const doc = await task.promise;
    const images:string[] = [];
    let text = "", truncated=false;
    const pages = Math.min(doc.numPages,12);
    for (let i=1;i<=pages;i++) {
      const page = await doc.getPage(i);
      if (i<=3) {
        const box = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:1200/Math.max(box.width,box.height)});
        const canvas = canvasFor(viewport.width,viewport.height);
        await page.render({canvas,viewport}).promise;
        images.push(jpeg(canvas));
      }
      const content = await page.getTextContent();
      text += content.items.map(item=>"str" in item ? item.str : "").join(" ")+"\n";
      page.cleanup();
      if (text.length>fileLimits.text) {
        truncated=true;
        text=text.slice(0,fileLimits.text-32).replace(/[\ud800-\udbff]$/,"")+"\n[PDF excerpt truncated]";
        if(i>=3) break;
      }
    }
    return {file:{name:file.name,kind:"pdf",images,text},size:file.size,
      detail:images.length+"/"+doc.numPages+" pages as images"+(truncated?", first 20,000 characters only":", text from "+pages+" pages")};
  } catch {
    throw Error("Use an unlocked PDF or export selected pages.");
  } finally { await task.destroy(); }
}

async function convert(file: File):Promise<Item> {
  const {name,size} = file;
  if (!validName(name) || !size) throw Error("Choose a non-empty file with a short, plain name.");
  if (file.type==="application/pdf" || /\.pdf$/i.test(name)) return pdfFile(file);
  if (/^image\/(jpeg|png|gif|webp|avif|bmp)$/i.test(file.type) || /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name)) {
    const bitmap = await createImageBitmap(file).catch(()=>{throw Error("Cannot read image. Try PNG or JPEG.");});
    try {
      const scale = Math.min(1,1200/Math.max(bitmap.width,bitmap.height));
      const canvas = canvasFor(bitmap.width*scale,bitmap.height*scale);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      return {file:{name,kind:"image",images:[jpeg(canvas)]},size,detail:"Image preview"};
    } finally { bitmap.close(); }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  try { text = new TextDecoder("utf-8",{fatal:true}).decode(bytes); } catch { /* Binary */ }
  if (text && !text.includes("\0")) return {file:{name,kind:"text",text},size,detail:text.length+" characters"};
  if (size > 1087500) throw Error("Binary files must be smaller than 1 MiB.");
  let binary = "";
  for (let i=0;i<size;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return {file:{name,kind:"file",data:btoa(binary)},size,detail:"CLI file, agent support varies"};
}

function paint() {
  const list = document.getElementById("chat-files");
  if (!list) return;
  list.replaceChildren();
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.title = item.file.name+", "+item.detail;
    btn.setAttribute("aria-label","Remove "+item.file.name);
    if (item.file.images?.length) {
      const img = new Image(32,32);
      img.alt = "";
      img.src = "data:image/jpeg;base64,"+item.file.images[0];
      btn.append(img);
    }
    const label = document.createElement("span");
    label.textContent = item.file.name;
    btn.append(label,"×");
    btn.onclick = () => { items = items.filter(x=>x!==item); error=""; paint(); };
    list.append(btn);
  }
  const info = document.getElementById("chat-file-info")!;
  info.textContent = preparing ? "Preparing files locally…" : error || (items.length ?
    ["Shared with the agent on send",...items.filter(x=>x.file.kind==="pdf"||x.file.kind==="file").map(x=>x.detail)].join(", ") : "");
  info.classList.toggle("failed",!!error);
  changed();
}

async function add(files:File[]) {
  if (preparing || !files.length) return;
  preparing = true;
  error = "";
  paint();
  try {
    if (items.length + files.length > fileLimits.count) throw Error("Attach up to five files.");
    if (items.reduce((n,x)=>n+x.size,0) + files.reduce((n,f)=>n+f.size,0) > fileLimits.bytes)
      throw Error("Select up to 8 MiB of files at a time.");
    const batch:Item[] = [];
    for (const file of files) {
      batch.push(await convert(file));
      checkFiles([...items,...batch].map(x=>x.file));
    }
    items.push(...batch);
  } catch (err) { error = (err as Error).message; }
  finally { preparing=false; paint(); }
}

export const chatFiles = {
  get preparing() { return preparing; },
  snapshot:()=>items.map(x=>x.file),
  accepted(sent:ChatFile[]) {
    items = items.filter(x=>!sent.includes(x.file));
    paint();
  },
  bind(onChange:()=>void) {
    const picker = document.getElementById("chat-picker") as HTMLInputElement|null;
    if (!picker) return;
    changed = onChange;
    document.getElementById("chat-attach")!.onclick = ()=>picker.click();
    picker.onchange = ()=> { void add(Array.from(picker.files || [])); picker.value = ""; };
    const frame = picker.closest<HTMLElement>(".compose-frame")!;
    frame.onpaste = e => {
      if (e.clipboardData?.files.length) { e.preventDefault(); void add([...e.clipboardData.files]); }
    };
    frame.ondragover = e => {
      if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); frame.classList.add("dragging"); }
    };
    frame.ondragleave = ()=>frame.classList.remove("dragging");
    frame.ondrop = e => {
      e.preventDefault();
      frame.classList.remove("dragging");
      if (e.dataTransfer) void add([...e.dataTransfer.files]);
    };
    paint();
  }
};
