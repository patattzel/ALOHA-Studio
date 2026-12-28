"use strict";
const el = s => document.querySelector(s);
const dialog = el("dialog");
const escapeText = s => String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const clock = m => Math.floor(m/60)+":"+String(m%60).padStart(2,"0");
const num = n => n.toLocaleString("de-CH");
const priorities = ["","Normal","Wichtig","Dringend"];
const pins = [[38,24],[69,41],[19,56],[79,81],[14,22],[89,61]];
const slots = [
  [1,1080,"Ava Noor"],[4,1095,"Studio Süd"],[1,1140,"Juno Drive"],[4,1170,"Platzregen"],
  [1,1215,"The Velvets"],[4,1245,"Klangwerk"],[1,1290,"Electric Iris"],[4,1320,"Neon Blau"],
  [1,1365,"Komet"],[4,1395,"Mira Sol"]
];
let b, page=0, stage=0, zoom=1, sending=false;
const active = () => b.tickets.flatMap((t,i)=>t.done ? [] : [{...t,id:i+1}]).sort((x,y)=>y.priority-x.priority || y.id-x.id);
const available = id => !active().some(t=>t.crew===id);
const zone = id => b.zones[id-1];
function warn(msg) {
  const target = dialog.open ? el("dialog [role=alert]") : el("#error");
  target.textContent = msg;
  setTimeout(()=>{if(target.textContent===msg) target.textContent=""},6000);
}
async function sync(fields) {
  if (sending) return;
  sending=true;
  try {
    const res=await fetch("/ops",fields ? {method:"POST",body:new URLSearchParams({...fields,rev:b.rev}),
      headers:{"X-CSRF-Token":el("[name=csrf-token]").content}} : {cache:"no-store"});
    const data=await res.json();
    if (res.status===409) {dialog.close();sending=false; await sync(); warn(data.error);return}
    if (!res.ok) { warn(data.error || "Bitte neu laden."); return }
    b=data;
    dialog.close();
    render();
  } catch {warn("Verbindung unterbrochen. Bitte neu laden.")}
  finally {sending=false}
}
function stats() {
  const count = Math.min(12460+(b.minutes-1110)*7,14500), free=b.crews.filter((_,i)=>available(i+1)).length;
  return `<section class="stats">
  <div><small>Auf dem Gelände</small><strong>${num(count)}</strong>
  <svg aria-hidden="true" viewBox="0 0 100 36"><path d="M0 32 12 27 22 29 36 19 48 21 65 10 77 12 98 2V36H0Z" fill="#dbf3e6"/><path stroke="#128663" stroke-width="3" fill="none" d="M0 32 12 27 22 29 36 19 48 21 65 10 77 12 98 2"/></svg></div>
  <div><small>Auslastung</small><strong>${Math.round(count/150)} %</strong><meter max="15000" value="${count}"></meter></div>
  <div><small>Teams verfügbar</small><strong>${free} <em>/ 6</em></strong><div class="dots">${"●".repeat(free)}<i>${"●".repeat(6-free)}</i></div></div>
  <div><small>Offene Meldungen</small><strong>${active().length}</strong><span class="summary">${active().filter(t=>t.priority===3).length} dringend</span></div></section>`
}
function mapView() {
  return `<section class="panel"><div class="row"><h2>Geländeplan</h2><div class="tools">
  <button data-zoom="-1" aria-label="Verkleinern" ${zoom===1?"disabled":""}>−</button>
  <button data-zoom="1" aria-label="Vergrössern" ${zoom===2?"disabled":""}>＋</button></div></div>
  <div class="scroll"><div class="map" style="width:${zoom*100}%">${pins.map(([x,y],i)=>`<button data-zone="${i+1}" style="left:${x}%;top:${y}%"><span class="${active().some(t=>t.zone===i+1)?"marked":""}">${zone(i+1)}</span></button>`).join("")}</div></div>
  <footer><span>● &nbsp; Frei</span><span>● &nbsp; Meldung</span><span>↑ &nbsp; Nord</span></footer></section>`;
}
function tickets() {
  return `<section class="panel"><div class="row"><h2>Einsätze</h2><button class="sub" data-page="3">Journal ↗</button></div>
  <div class="queue">${active().map(t=>`<button class="ticket ${t.priority===3?"urgent":""}" data-ticket="${t.id}">
  <small><b class="p${t.priority}">${priorities[t.priority]}</b> &nbsp; ${zone(t.zone)} <time>${clock(t.at)}</time></small>
  <strong>${escapeText(t.title)}</strong><span>${t.crew?"● &nbsp; "+b.crews[t.crew-1]+" im Einsatz":"Team zuweisen"} <i>→</i></span></button>`).join("")||"<p>Alle Einsätze erledigt.</p>"}</div></section>`;
}
function program() {
  return `<section class="panel"><div class="row"><h2>Programm</h2><select aria-label="Bühne" id="stage">${[0,1,4].map(id=>`<option value="${id}" ${stage===id?"selected":""}>${zone(id)||"Alle Bühnen"}</option>`).join("")}</select></div>
  ${slots.filter(([z])=>!stage||stage===z).map(([z,m,name])=>`<div class="slot ${b.minutes>=m && b.minutes<m+60?"now":""}"><time>${clock(m)}</time><strong>${name}</strong><span>${zone(z)}</span><b>${b.minutes<m?"In "+(m-b.minutes)+" min":b.minutes<m+60?"● Auf der Bühne":"Beendet"}</b></div>`).join("")}</section>`;
}
function teams() {
  return `<section class="panel"><div class="row"><h2>Teams</h2></div>${b.crews.map((c,i)=>{
    const t = active().find(t=>t.crew===i+1);
    return `<div class="team"><strong>${c}</strong>${t?`<button class="sub" data-ticket="${t.id}">${escapeText(t.title)} ↗</button>`:"<span>● Verfügbar</span>"}</div>`
  }).join("")}</section>`;
}
function journal() {
  return `<section class="panel"><div class="row"><h2>Journal</h2><button class="sub" data-export>CSV ↓</button></div>${[...b.log].reverse().map(e=>`<div class="entry"><time>${clock(e.at)}</time><span>${escapeText(e.text)}</span></div>`).join("")}</section>`;
}
function render() {
  el("time").textContent=clock(b.minutes);
  el("[data-advance]").disabled=b.minutes>=1410;
  document.querySelectorAll("nav button").forEach((n,i)=>n.setAttribute("aria-pressed",i===page));
  el("#content").innerHTML=stats()+[()=>`<div class="grid">${mapView()}${tickets()}</div>`,program,teams,journal][page]();
}
function modal(title,content) {
  dialog.innerHTML=`<div class="row"><h2 id="modal">${escapeText(title)}</h2><button class="sub" aria-label="Schliessen" data-hide>✕</button></div><div class="body">${content}<div role="alert"></div></div>`;
  if(!dialog.open) dialog.showModal();
}
function options(list,selected=1){
  return list.map((n,i)=>n?`<option value="${i+1}" ${selected===i+1?"selected":""}>${n}</option>`:"").join("");
}
function newTicket(z) {
  modal("Neue Meldung",`<form><input type="hidden" name="action" value="create"><label>Ort<select name="zone">${options(b.zones,z)}</select></label><label>Meldung<input required minlength="3" maxlength="72" name="title" placeholder="Was wird benötigt?"></label><label>Priorität<select name="priority">${options(priorities.slice(1))}</select></label><button class="primary">Meldung erstellen</button></form>`);
  el("input[name=title]").focus();
}
function detail(id) {
  const t=b.tickets[id-1], free=b.crews.map((c,i)=>available(i+1)?c:null);
  modal(t.title,`<p>${zone(t.zone)} · ${clock(t.at)} · ${priorities[t.priority]}</p>
  <form><input type="hidden" name="ticket" value="${id}">
  ${t.crew?`<input type="hidden" name="action" value="close"><p>Team ${b.crews[t.crew-1]} im Einsatz</p><button class="primary">Einsatz abschliessen</button>`:
  free.some(Boolean)?`<input type="hidden" name="action" value="assign"><label>Verfügbares Team<select name="crew">${options(free)}</select></label><button class="primary">Team zuweisen</button>`:"Alle Teams im Einsatz"}</form>`);
}
function exportLog() {
  const a=document.createElement("a");
  const csv=b.log.map(e=>clock(e.at)+';"'+e.text.replaceAll('"','""')+'"').join("\r\n");
  a.href=URL.createObjectURL(new Blob(["\uFEFFZeit;Eintrag\r\n"+csv],{type:"text/csv"}));
  a.download="atlas.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
document.addEventListener("click",e=>{
  const d=e.target.closest("button")?.dataset;
  if(!d||!b||sending) return;
  if("hide" in d) dialog.close();
  if(d.page) {page=Number(d.page);render()}
  if(d.zoom) {zoom+=Number(d.zoom)*.5;render()}
  if("advance" in d) sync({action:"advance"});
  if("new" in d) newTicket(Number(d.new)||1);
  if(d.ticket) detail(+d.ticket);
  if("export" in d) exportLog();
  if(d.zone) {
    const z=+d.zone, act=slots.find(([a,m])=>a===z&&b.minutes>=m&&b.minutes<m+60);
    modal(zone(z),`${act?"<p>Auf der Bühne · "+act[2]+"</p>":""}<p>Offene Meldungen · ${active().filter(t=>t.zone===z).length}</p><button class="primary" data-new="${z}">Hier melden</button>`);
  }
});
dialog.addEventListener("submit",e=>{e.preventDefault();sync(Object.fromEntries(new FormData(e.target)))});
document.addEventListener("change",e=>{if(e.target.id==="stage"){stage=+e.target.value;render()}});
sync();
