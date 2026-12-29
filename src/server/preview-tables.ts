import type { Express } from "express";
import { DataInspector } from "./data-inspector.js";

// Never substitute the live file if the preview is unavailable. These routes
// intentionally expose no write operations, exports, auth tables or credentials.
export function previewTables(app: Express, file?: string) {
  const reader = file ? new DataInspector(file,true) : null;
  const visible = (name:string) => !/^(?:sqlite_|_?aloha_)/i.test(name);
  const base="/api/data/preview/tables";
  app.use(base,(req,res,next)=>{
    res.set("Cache-Control","no-store");
    if(!["GET","HEAD"].includes(req.method)) {res.sendStatus(405);return}
    next();
  });
  app.get(base,(_req,res)=>{
    try {
      const tables=reader?.listTables().filter(t=>visible(t.name))??[];
      res.json({tables});
    } catch { res.status(409).json({error:"Could not open preview data. Reload the preview and retry."}) }
  });
  app.get(base+"/:table/rows",(req,res)=>{
    const table=String(req.params.table);
    if(!reader||!visible(table)){res.status(404).json({error:"Preview table unavailable."});return}
    try {
      const text=typeof req.query.search==="string"?req.query.search.slice(0,256):"";
      const result=reader.queryRows(table,text,Number.parseInt(String(req.query.limit),10)||50,Number.parseInt(String(req.query.offset),10)||0);
      for(const row of result.rows){
        for(const [key,value] of Object.entries(row)){
          if(value===null)continue;
          if(/password|secret|token|(?:^|_)session(?:_|$)|api_key|^pin$/i.test(key)) row[key]="[hidden]";
          else if(value instanceof Uint8Array) row[key]="[binary]";
        }
      }
      res.json(result);
    } catch {res.status(400).json({error:"Preview table unavailable."})}
  });
}
