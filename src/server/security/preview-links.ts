import {randomBytes} from "node:crypto";
import {parse,serialize,type DefaultTreeAdapterMap} from "parse5";

// An opaque sandbox cannot depend on same-site cookies (also for web fonts).
// Keep the real preview JWT out of markup, assets, browser history and logs.
// These random, short-lived handles are only resolved by the draft proxy.
export class DraftLinks {
  private handles = new Map<string,{jwt:string,until:number}>();
  issue(jwt:string){
    const id=randomBytes(24).toString("hex");
    if(this.handles.size>=256) this.handles.delete(this.handles.keys().next().value!);
    this.handles.set(id,{jwt,until:Date.now()+30*60000});
    return id;
  }
  resolve(handle:string){
    const grant=this.handles.get(handle);
    if(grant && Date.now()<grant.until)return grant.jwt;
    this.handles.delete(handle);
    return null;
  }
}

export function localLink(value:string,base:URL,id:string){
  if(!value.trim()||value.trim().startsWith("#"))return value;
  try{
    const url=new URL(value,base);
    if(url.origin!==base.origin||url.username||url.password||
       /^\/(?:_studio|api|ws|auth|__aloha_access)(?:\/|$)/i.test(url.pathname))return value;
    url.searchParams.delete("__aloha_preview_token");
    url.searchParams.set("__aloha_draft",id);
    return url.href;
  }catch{return value}
}

export function draftCss(css:string,base:URL,id:string) {
  return css.replace(/url\(\s*(["']?)([^()"'\s]{1,2048})\1\s*\)/gi,(original:string,_quote:string,raw:string)=>{
    const rewritten=localLink(raw,base,id);
    return rewritten===raw?original:'url("'+rewritten.replace(/"/g,"%22")+'")';
  });
}

export function draftPage(html:string,base:URL,id:string){
  const tree=parse(html);
  const pending:DefaultTreeAdapterMap["node"][]=[tree];
  while(pending.length){
    const el=pending.pop()!;
    if("childNodes" in el)pending.push(...el.childNodes);
    if(!("tagName" in el))continue;
    if(el.tagName==="style")for(const n of el.childNodes)if("value" in n)n.value=draftCss(n.value,base,id);
    for(const a of el.attrs) {
      if(a.name==="style")a.value=draftCss(a.value,base,id);
      if(a.name==="href"&&el.tagName==="link"&&!el.attrs.some(x=>x.name==="rel"&&/^(stylesheet|preload|icon|modulepreload)$/i.test(x.value)))continue;
      if(/^(src|poster|action|formaction|hx-get|hx-post|hx-put|hx-delete|hx-patch)$/.test(a.name)||
         (a.name==="href"&&/^(a|link|area)$/.test(el.tagName)))a.value=localLink(a.value,base,id);
      if(a.name==="srcset"&&!a.value.includes("data:"))a.value=a.value.split(",").map(v=>{
        const [src,...rest]=v.trim().split(/\s+/);
        return [localLink(src,base,id),...rest].join(" ");
      }).join(", ");
    }
  }
  return serialize(tree);
}
