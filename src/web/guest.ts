import {guestAgents,type GuestAgent,type GuestReview} from "../shared/guest-agents.js";

function dialog(title:string, button:string) {
  const popup = document.createElement("dialog");
  popup.className = "guest-dialog";
  popup.setAttribute("aria-label",title);
  popup.innerHTML = `<header><h2></h2></header><section></section>
    <footer><button class="btn" type="button">Cancel</button>
    <button class="btn btn-primary" type="button"></button></footer>`;
  popup.querySelector("h2")!.textContent = title;
  const body = popup.querySelector("section")!;
  const [cancel,confirm] = Array.from(popup.querySelectorAll("button"));
  cancel.onclick = () => popup.close();
  confirm.textContent = button;
  popup.onclose = () => popup.remove();
  document.body.append(popup);
  return {popup,body,confirm,cancel};
}

export function chooseGuest(start:(agent:GuestAgent)=>void) {
  const {popup,body,confirm} = dialog("Isolated agent","Start session");
  body.innerHTML = `<label>Choose a CLI<select class="select"></select></label>
    <p class="guest-budget"></p>
    <p>Work on a temporary copy of your draft. Sign in separately. The CLI can send source code to its provider. Only reviewed changes can return to Studio.</p>
    <details><summary>Allowed HTTPS destinations</summary><p></p></details>
    <p>One Linux guest at a time. Closing it or leaving it idle for 15 minutes discards the login and unapplied edits.</p>`;
  const select = body.querySelector("select")!;
  select.add(new Option("Select an agent…",""));
  for (const [id,agent] of Object.entries(guestAgents)) select.add(new Option(agent.label+" · "+agent.version,id));
  confirm.disabled = true;
  select.onchange = () => {
    const tool = guestAgents[select.value as GuestAgent];
    confirm.disabled = !tool;
    body.querySelector(".guest-budget")!.textContent = tool ?
      tool.memory+" MiB guest RAM · "+tool.size+" MiB first download · Sign in with "+tool.login+" · Then run "+select.value+"-auto" : "";
    body.querySelector("details p")!.textContent = tool?.hosts.join(", ") ?? "";
  };
  confirm.onclick = () => {
    const id = select.value as GuestAgent;
    popup.close();
    start(id);
  };
  popup.showModal();
}

export function showGuestReview(proposal:GuestReview, blocked:boolean, apply:(closeGuest:boolean)=>void) {
  const {popup,body,confirm,cancel} = dialog("Review changes","Apply to draft");
  popup.classList.add("guest-review");
  body.innerHTML = `<p>Compare the original copy with the proposed files. Only additions and edits to Lua, EtLua, CSS, HTML and JavaScript are included. Deletions stay in the guest.</p>`;
  for (const file of proposal.files) {
    const row = document.createElement("details");
    row.open = proposal.files.length === 1;
    const title = document.createElement("summary");
    title.textContent = (file.before === null ? "New · " : "Edited · ") + file.path;
    row.append(title);
    for (const [label,text] of [["Original",file.before],["Proposed",file.content]]) {
      if (text === null) continue;
      const heading = document.createElement("strong");
      heading.textContent = label;
      const code = document.createElement("pre");
      code.textContent = text;
      row.append(heading,code);
    }
    body.append(row);
  }
  if (blocked) {
    const hint = document.createElement("p");
    hint.className = "guest-warning";
    hint.textContent = "Turbo is on. Hold the live version in History or switch to Safe publishing, then review again.";
    body.prepend(hint);
    cancel.textContent = "Close";
    confirm.disabled = true;
  }
  const close = document.createElement("input");
  close.type = "checkbox";
  if (!blocked) {
    const label = document.createElement("label");
    label.append(close," Close guest after applying to free RAM. This discards its sign-in and any remaining edits.");
    body.prepend(label);
  }
  confirm.onclick = () => { popup.close(); apply(close.checked); };
  popup.showModal();
}
