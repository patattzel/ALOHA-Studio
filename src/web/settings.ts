import { escapeHtml } from "./html.js";
import { bindTabs } from "./layers.js";
import type { AgentConfig, SiteConfig } from "../shared/types.js";
import type { UpdateSettingsRequest } from "./api.js";

export const sections = { site:"Site", ai:"AI & budget", access:"Team & access", tools:"Tools" };
export type SettingsSection = keyof typeof sections;

export function settingsTabs(active: SettingsSection) {
  return `<div class="subtabs settings-nav" role="tablist" aria-label="Settings pages">
    ${Object.entries(sections).map(([id,title]) =>
      `<button type="button" class="subtab" role="tab" id="settings-tab-${id}" data-settings-tab="${id}" aria-selected="${id===active}">${escapeHtml(title)}</button>`).join("")}
  </div>`;
}

export function selectSettings(main: HTMLElement, active: SettingsSection, select: (id:SettingsSection) => void) {
  const list = main.querySelector<HTMLElement>(".settings-nav")!;
  for (const btn of list.querySelectorAll<HTMLButtonElement>("[data-settings-tab]")) {
    const id = btn.dataset.settingsTab as SettingsSection;
    const panel = main.querySelector<HTMLElement>("#settings-"+id)!;
    btn.classList.toggle("is-active",id===active);
    btn.setAttribute("aria-selected",String(id===active));
    btn.onclick = () => select(id);
    panel.hidden = id!==active;
    panel.setAttribute("role","tabpanel");
    panel.setAttribute("aria-labelledby",btn.id);
    panel.tabIndex = 0;
  }
  bindTabs(list,main.querySelector("#settings-"+active)!);
  for (const btn of list.querySelectorAll<HTMLButtonElement>("[data-settings-tab]"))
    btn.setAttribute("aria-controls","settings-"+btn.dataset.settingsTab);
}

const providers = {openai:"OpenAI",gemini:"Gemini",anthropic:"Anthropic",openrouter:"OpenRouter",ollama:"Ollama",custom:"Custom"};
export function directAi(config: SiteConfig) {
  const ai = config.agentConfig;
  return `<section class="card card-pad site-form">
    <h2 class="card-title">API budget</h2>
    <output id="api-spend"></output>
    <form class="site-form" id="budget-form">
      <label class="field"><span class="field-label">Daily cap in USD</span>
        <input class="input" id="daily-budget" type="number" step="0.01" min="0" required value="${escapeHtml(config.dailyBudgetUsd ?? 0)}">
      </label>
      <p class="card-desc">A zero cap stops metered requests. Subscription usage and terminal commands are billed separately.</p>
      <button type="submit" class="btn">Save budget</button>
    </form>
  </section>
  <form id="direct-ai" class="card card-pad site-form">
    <h2 class="card-title">Direct LLM connection</h2>
    <p class="card-desc">Use a model API instead of a signed-in account for automatic tasks. Saving switches the active connection.</p>
    <label class="field"><span class="field-label">Provider</span>
      <select class="select" id="ai-provider">
        ${Object.entries(providers).map(([id,label])=>`<option value="${id}" ${id===ai.provider?"selected":""}>${label}</option>`).join("")}
      </select>
    </label>
    <label class="field"><span class="field-label">Builder model</span>
      <input class="input" id="builder-model" required value="${escapeHtml(ai.builderModel)}">
    </label>
    <label class="field"><span class="field-label">Review model</span>
      <input class="input" id="guard-model" required value="${escapeHtml(ai.guardModel)}">
    </label>
    <label class="field"><span class="field-label">Ollama URL</span>
      <input class="input" id="ollama-url" type="url" value="${escapeHtml(ai.ollamaBaseUrl || "")}" placeholder="http://127.0.0.1:11434">
    </label>
    <label class="field"><span class="field-label">Custom API URL</span>
      <input class="input" id="custom-url" type="url" required value="${escapeHtml(ai.customBaseUrl || "")}">
    </label>
    <p class="card-desc" id="provider-note"></p>
    <button type="submit" class="btn btn-primary">Use direct API</button>
  </form>
  <section class="card card-pad site-form">
    <h2 class="card-title">Encrypted AI profile</h2>
    <p class="card-desc">Transfer the model settings, budget and allowed hosts. You can include credentials when exporting.</p>
    <div class="toolbar-row"><button class="btn" id="profile-export">Export profile</button>
      <button class="btn" id="profile-import">Import profile</button></div>
  </section>`;
}

export function bindDirectAi(main: HTMLElement, save: (data:UpdateSettingsRequest)=>Promise<void>) {
  const input = (id: string) => main.querySelector<HTMLInputElement>("#"+id)!;
  const provider = main.querySelector<HTMLSelectElement>("#ai-provider")!;
  const update = () => {
    for (const id of ["custom","ollama"]) {
      const field = input(id+"-url");
      field.closest("label")!.hidden = field.disabled = provider.value !== id;
    }
    main.querySelector("#provider-note")!.textContent = provider.value === "ollama"
      ? "Leave the URL empty for local Ollama. Add private hosts to the allowed hosts in Site."
      : "Store " + provider.value.toUpperCase() + "_API_KEY in Studio API keys below." +
        (provider.value==="custom" ? " Only connect to a service you trust with your key and prompts." : "");
  };
  provider.onchange = update;
  update();
  const aiForm = main.querySelector<HTMLFormElement>("#direct-ai")!;
  bindAction(aiForm, async () => {
    const agentConfig: Partial<AgentConfig> = {
      accountAdapter:null, adapter:"direct-llm",provider:provider.value as AgentConfig["provider"],
      builderModel:input("builder-model").value.trim(), guardModel:input("guard-model").value.trim()
    };
    if (!agentConfig.builderModel || !agentConfig.guardModel) throw Error("Enter both model names.");
    if (provider.value==="custom" || provider.value==="ollama") {
      const raw = input(provider.value+"-url").value.trim();
      const url = URL.parse(raw);
      if (raw && (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash))
        throw Error("Use an HTTP or HTTPS URL without credentials, query or fragment.");
      if (provider.value==="ollama") agentConfig.ollamaBaseUrl = raw;
      else agentConfig.customBaseUrl = raw;
    }
    await save({agentConfig});
  });
  bindAction(main.querySelector("#budget-form"), () => save({dailyBudgetUsd:input("daily-budget").valueAsNumber}));
}

// Disable only controls that were originally enabled. Keep failed drafts
// editable and the error next to the form, even after a toast times out.
export function bindAction(target: HTMLElement | null, run: () => Promise<void>) {
  if (!target) return;
  const form = target instanceof HTMLFormElement;
  const host = form ? target.querySelector(".modal-body") ?? target : target.parentElement!;
  target.addEventListener(form ? "submit" : "click", async event => {
    event.preventDefault();
    if (target.ariaBusy === "true") return;
    const controls = form ? Array.from(target.querySelectorAll<HTMLButtonElement>('button:enabled')) : [target as HTMLButtonElement];
    target.ariaBusy = "true";
    controls.forEach(button => button.disabled = true);
    host.querySelector(":scope > .action-error")?.remove();
    try {
      await run();
      if (target instanceof HTMLFormElement) {
        for (const el of target.elements) if (el instanceof HTMLElement) delete el.dataset.edited;
      }
    } catch (err) {
      const error = document.createElement("p");
      error.className = "action-error";
      error.setAttribute("role","alert");
      error.textContent = err instanceof Error ? err.message : "Action failed. Please retry.";
      host.append(error);
      error.scrollIntoView({block:"nearest"});
    } finally {
      target.ariaBusy = "false";
      controls.forEach(button => button.disabled = false);
    }
  });
}

// Keep dynamically built tool and team panels mounted across settings saves.
// For the remaining forms carry over only edits, so saved values can refresh.
export function keepSettings(main: HTMLElement) {
  const previous = main.querySelector<HTMLElement>(".settings-page");
  const top = previous?.parentElement?.scrollTop || 0;
  const panels = previous?.querySelectorAll<HTMLElement>("#settings-tools,#settings-access,#preview-embeds") ?? [];
  const fields = previous?.querySelectorAll<HTMLInputElement|HTMLSelectElement>("[data-edited][id]") ?? [];
  const focused = document.activeElement;
  return () => {
    for (const panel of panels) main.querySelector("#"+panel.id)?.replaceWith(panel);
    for (const old of fields) {
      const field = document.getElementById(old.id);
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) continue;
      field.value = old.value;
      if (field instanceof HTMLInputElement && old instanceof HTMLInputElement) field.checked = old.checked;
      field.dataset.edited = "";
    }
    const page = main.querySelector<HTMLElement>(".settings-page")!;
    page.oninput = event => {
      const target = event.target;
      if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) &&
          target.id !== "ai-account" && target.closest("#settings-ai,#settings-site")) target.dataset.edited = "";
    };
    main.querySelector(".scroll-page")?.scrollTo(0,top);
    if (focused instanceof HTMLElement && focused.id && !focused.isConnected)
      document.getElementById(focused.id)?.focus({preventScroll:true});
  };
}
