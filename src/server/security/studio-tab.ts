import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import type {IncomingMessage} from "node:http";
import type {Request, Response} from "express";
import {parseCookies} from "./studio-auth.js";

// Only a top-level navigation receives the proof. A same-host visitor script
// cannot read the editor's HTML via fetch or frame it. Bind it to this browser,
// not an account id, so a login or logout in the tab remains possible.
const key=randomBytes(32);
const proof=(value:string)=>createHmac("sha256",key).update(value).digest("hex");
const cookie=(secure:boolean)=> secure?"__Host-aloha_tab":"aloha_tab";
export function editorDocument(req:Request,res:Response,html:string,secure:boolean) {
  res.set("Cache-Control","private, no-store").type("html");
  if(req.headers["sec-fetch-mode"]!=="navigate"||req.headers["sec-fetch-dest"]!=="document"){
    res.send(html);
    return;
  }
  const name=cookie(secure);
  let seed=parseCookies(req.headers.cookie)[name];
  if(!/^[a-f0-9]{64}$/.test(seed||"")){
    seed=randomBytes(32).toString("hex");
    res.append("Set-Cookie",name+"="+seed+"; Path=/; HttpOnly; SameSite=Lax"+(secure?"; Secure":""));
  }
  res.send(html.replace("<head>",'<head><meta name="aloha-tab" content="'+proof(seed)+'">'));
}

export function validTab(req:IncomingMessage,ws=false,requireSecureProof=false){
  const cookies=parseCookies(req.headers.cookie);
  const seed=cookies["__Host-aloha_tab"]||(requireSecureProof ? undefined : cookies.aloha_tab);
  const site=req.headers["sec-fetch-site"];
  // Non-browser tooling uses signed session authentication and the existing
  // origin guard. Browser requests must have a navigation proof.
  if(!requireSecureProof && !seed && !site && !req.headers["sec-fetch-dest"])return true;
  if(!seed || (site && site!=="same-origin"))return false;
  const supplied=ws?String(req.headers["sec-websocket-protocol"]||"").replace(/^aloha\./,""):String(req.headers["x-aloha-tab"]||"");
  return /^[a-f0-9]{64}$/.test(supplied)&&timingSafeEqual(Buffer.from(supplied),Buffer.from(proof(seed)));
}
