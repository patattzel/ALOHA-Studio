import {randomBytes} from "node:crypto";
import {parse,parseFragment,serialize,type DefaultTreeAdapterMap} from "parse5";

export function loopbackPreview(origin: string) {
  const url = new URL(origin);
  return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

// An opaque sandbox cannot depend on same-site cookies (also for web fonts).
// Keep the real preview JWT out of markup, assets, browser history and logs.
// These random, short-lived handles are only resolved by the draft proxy.
export class DraftLinks {
  private handles = new Map<string,{jwt:string,until:number,scope:string,probe:boolean}>();
  issue(jwt:string,scope='',probe=false){
    const id=randomBytes(24).toString("hex");
    if(this.handles.size>=256) this.handles.delete(this.handles.keys().next().value!);
    this.handles.set(id,{jwt,scope,probe,until:Date.now()+30*60000});
    return id;
  }
  // Bind once, on the redirected document GET. A later request without
  // credentials must never switch the draft to a different cookie jar.
  bindLoopbackCookies(handle:string, secure:boolean) {
    const grant = this.handles.get(handle);
    if (!grant?.probe) return;
    grant.probe = false;
    if (!secure) grant.scope = "";
  }
  cookieScope(handle:string){
    const grant=this.handles.get(handle);
    // An eviction during asynchronous validation must never select another jar.
    if(!grant || Date.now()>=grant.until) throw Error("Draft link expired");
    return grant.scope;
  }
  resolve(handle:string){
    const grant=this.handles.get(handle);
    if(grant && Date.now()<grant.until)return grant.jwt;
    this.handles.delete(handle);
    return null;
  }
}

export function localLink(value:string,base:URL,id:string,split=false){
  if(!value.trim()||value.trim().startsWith("#"))return value;
  try{
    const url=new URL(value,base);
    if(url.origin!==base.origin||url.username||url.password||
       /^\/(?:_studio|__aloha_access)(?:\/|$)/i.test(url.pathname) ||
       (!split && /^\/(?:api|ws|auth)(?:\/|$)/i.test(url.pathname)))return value;
    url.searchParams.delete("__aloha_preview_token");
    url.searchParams.set("__aloha_draft",id);
    return url.href;
  }catch{return value}
}

export function draftCss(css:string,base:URL,id:string,split=false) {
  return css.replace(/url\(\s*(["']?)([^()"'\s]{1,2048})\1\s*\)/gi,(original:string,_quote:string,raw:string)=>{
    const rewritten=localLink(raw,base,id,split);
    return rewritten===raw?original:'url("'+rewritten.replace(/"/g,"%22")+'")';
  });
}

export function draftPage(html:string,base:URL,id:string,split=false,fragment=false){
  const tree=fragment ? parseFragment(html) : parse(html);
  const pending:DefaultTreeAdapterMap["node"][]=[tree];
  while(pending.length){
    const el=pending.pop()!;
    if("childNodes" in el)for (const child of el.childNodes) pending.push(child);
    if ("content" in el) pending.push(el.content);
    if(!("tagName" in el))continue;
    if(el.tagName==="style")for(const n of el.childNodes)if("value" in n)n.value=draftCss(n.value,base,id,split);
    for(const a of el.attrs) {
      if(a.name==="style")a.value=draftCss(a.value,base,id,split);
      if(a.name==="href"&&el.tagName==="link"&&!el.attrs.some(x=>x.name==="rel"&&/^(stylesheet|preload|icon|modulepreload)$/i.test(x.value)))continue;
      if(/^(src|poster|action|formaction|(?:data-)?hx-(?:get|post|put|delete|patch|push-url|replace-url|ws))$/.test(a.name)||
         (a.name==="href"&&/^(a|link|area)$/.test(el.tagName))){
        if (!/hx-(push|replace)-url$/.test(a.name) || !/^(true|false)$/.test(a.value)) a.value=localLink(a.value,base,id,split);
      }
      if(a.name==="srcset"&&!a.value.includes("data:"))a.value=a.value.split(",").map(v=>{
        const [src,...rest]=v.trim().split(/\s+/);
        return [localLink(src,base,id,split),...rest].join(" ");
      }).join(", ");
    }
  }
  return serialize(tree);
}
