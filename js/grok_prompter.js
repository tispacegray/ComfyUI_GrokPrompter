// Grok Prompter v6 — custom horizontal UI (dark + purple)
// Left: mode / triggers / character / task (t2p only) / image (i2p only)
// Right: big prompt field with lock icon. Bottom: Generate | Regenerate | Proceed.
// Logic identical to v5: pause-review, lock, standalone regenerate.

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_NAME = "GrokPrompter";
const w = (node, name) => node.widgets?.find((x) => x.name === name);

// ---------------------------------------------------------------- css
const CSS = `
.gkp-root{--bg:#16121f;--panel:#1e1830;--panel2:#241c38;--bd:#4c3a78;--bd2:#5b3fa8;
  --acc:#8b5cf6;--acc2:#a78bfa;--txt:#e5e1f5;--dim:#9d94c4;
  display:flex;flex-direction:column;gap:8px;height:100%;box-sizing:border-box;
  background:var(--bg);border:1px solid var(--bd2);border-radius:8px;padding:10px;
  font:12px/1.35 -apple-system,'Segoe UI',Roboto,sans-serif;color:var(--txt);}
.gkp-root *{box-sizing:border-box;font:inherit;color:inherit;}
.gkp-row{display:flex;gap:8px;align-items:center;}
.gkp-main{display:flex;gap:10px;flex:1;min-height:0;}
.gkp-left{display:flex;flex-direction:column;gap:8px;width:42%;min-width:220px;overflow-y:auto;}
.gkp-right{display:flex;flex-direction:column;gap:6px;flex:1;min-width:0;}
.gkp-lbl{font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:var(--dim);margin-bottom:3px;}
.gkp-in,.gkp-sel,.gkp-ta{width:100%;background:var(--panel);border:1px solid var(--bd);
  border-radius:6px;padding:6px 8px;outline:none;transition:border-color .15s;}
.gkp-in:focus,.gkp-sel:focus,.gkp-ta:focus{border-color:var(--acc);}
.gkp-ta{resize:vertical;min-height:52px;}
.gkp-prompt{flex:1;resize:none;min-height:120px;background:var(--panel2);
  border:1px solid var(--bd2);font-size:12.5px;line-height:1.45;}
.gkp-prompt.gkp-locked{border-color:#3fa86b;background:#1a2620;}
.gkp-seg{display:flex;border:1px solid var(--bd2);border-radius:6px;overflow:hidden;}
.gkp-seg button{flex:1;padding:6px 4px;background:var(--panel);border:none;cursor:pointer;color:var(--dim);}
.gkp-seg button.gkp-on{background:var(--acc);color:#fff;}
.gkp-btn{padding:8px 10px;border:1px solid var(--bd2);border-radius:6px;background:var(--panel);
  cursor:pointer;flex:1;text-align:center;transition:background .15s;}
.gkp-btn:hover{background:var(--panel2);}
.gkp-btn.gkp-prime{background:var(--acc);border-color:var(--acc);color:#fff;font-weight:600;}
.gkp-btn.gkp-prime:hover{background:#7c3aed;}
.gkp-btn:disabled{opacity:.45;cursor:default;}
.gkp-lock{width:28px;height:28px;flex:none;border:1px solid var(--bd2);border-radius:6px;
  background:var(--panel);cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;}
.gkp-lock.gkp-on{background:#1f3527;border-color:#3fa86b;}
.gkp-status{font-size:11px;color:var(--acc2);min-height:14px;flex:1;}
.gkp-up{width:auto;flex:none;padding:6px 8px;}
.gkp-hide{display:none!important;}
.gkp-prevbox{flex:1;min-height:0;display:flex;margin-top:6px;}
.gkp-prev{width:100%;height:100%;min-height:80px;object-fit:contain;object-position:top left;
  background:var(--panel);border:1px solid var(--bd);border-radius:6px;}
`;

function injectCss() {
    if (document.getElementById("gkp-css")) return;
    const s = document.createElement("style");
    s.id = "gkp-css";
    s.textContent = CSS;
    document.head.appendChild(s);
}

// ------------------------------------------------------- widget hiding
function hideW(node, name) {
    const wd = w(node, name);
    if (!wd) return null;
    wd.origType = wd.type;
    wd.type = "converted-widget";
    wd.hidden = true;
    wd.computeSize = () => [0, -4];
    const el = wd.element || wd.inputEl;
    if (el) el.style.display = "none";
    return wd;
}

// ------------------------------------------------------------ helpers
function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
}
function field(parent, label) {
    const box = el("div", null, parent);
    const l = el("div", "gkp-lbl", box);
    l.textContent = label;
    return box;
}

app.registerExtension({
    name: "GrokPrompter.UI",

    setup() {
        api.addEventListener("grok_prompter_review", ({ detail }) => {
            const node = app.graph.getNodeById(Number(detail.node_id));
            if (!node?._gkp) return;
            if (detail.error) { node._gkp.status(`⚠ ${detail.error}`); node._gkp.busy(false); return; }
            node._gkp.setPrompt(detail.prompt);
            node._gkp.review(true);
        });
        api.addEventListener("grok_prompter_done", ({ detail }) => {
            const node = app.graph.getNodeById(Number(detail.node_id));
            node?._gkp?.review(false);
        });
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_NAME) return;
        injectCss();

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const r = onNodeCreated?.apply(this, arguments);
            const node = this;
            node.color = "#4c1d95";      // purple header
            node.bgcolor = "#16121f";    // dark body

            // hide every stock widget (they keep holding the values)
            const W = {};
            ["api_key","mode","model","preset","custom_system_prompt","character",
             "trigger_words","task","image_notes","image_file","auto_approve","prompt_lock",
             "generated_prompt"].forEach((n) => (W[n] = hideW(node, n)));

            // ------------------------------------------------ build DOM
            const root = el("div", "gkp-root");
            let inReview = false;
            let busy = false;

            // top bar: preset | model | api key
            const top = el("div", "gkp-row", root);
            const presetSel = el("select", "gkp-sel", top);
            (W.preset?.options?.values ?? []).forEach((v) => presetSel.add(new Option(v, v)));
            presetSel.style.width = "130px"; presetSel.style.flex = "none";
            const modelSel = el("select", "gkp-sel", top);
            (W.model?.options?.values ?? []).forEach((v) => modelSel.add(new Option(v, v)));
            modelSel.style.width = "190px"; modelSel.style.flex = "none";
            const keyIn = el("input", "gkp-in", top);
            keyIn.type = "password"; keyIn.placeholder = "xAI API key";

            // main: left column + right prompt
            const main = el("div", "gkp-main", root);
            const left = el("div", "gkp-left", main);

            const segBox = field(left, "Mode");
            const seg = el("div", "gkp-seg", segBox);
            const segT = el("button", null, seg); segT.textContent = "text → prompt";
            const segI = el("button", null, seg); segI.textContent = "image → prompt";

            const cspBox = field(left, "Custom system prompt");
            const cspTa = el("textarea", "gkp-ta", cspBox);

            const trigBox = field(left, "Trigger words");
            const trigIn = el("input", "gkp-in", trigBox);
            trigIn.placeholder = "myLora_v3, ...";

            const charBox = field(left, "Character");
            const charTa = el("textarea", "gkp-ta", charBox);
            charTa.placeholder = "LoRA character description lines";

            const taskBox = field(left, "Task");
            const taskTa = el("textarea", "gkp-ta", taskBox);
            taskTa.placeholder = "What to generate";

            const notesBox = field(left, "Image notes (optional)");
            const notesTa = el("textarea", "gkp-ta", notesBox);
            notesTa.placeholder = "Refinements on top of the image analysis (e.g. make it night)";

            const imgBox = field(left, "Reference image");
            const imgRow = el("div", "gkp-row", imgBox);
            const imgSel = el("select", "gkp-sel", imgRow);
            (W.image_file?.options?.values ?? ["none"]).forEach((v) => imgSel.add(new Option(v, v)));
            const upBtn = el("button", "gkp-btn gkp-up", imgRow);
            upBtn.textContent = "📤";
            upBtn.title = "Upload image";
            const upInput = el("input", "gkp-hide", imgRow);
            upInput.type = "file"; upInput.accept = "image/*";
            const prevBox = el("div", "gkp-prevbox", imgBox);
            const prevImg = el("img", "gkp-prev", prevBox);
            prevImg.alt = "";
            const setPreview = (name) => {
                if (!name || name === "none") {
                    prevBox.classList.add("gkp-hide");
                    prevImg.removeAttribute("src");
                    return;
                }
                const i = name.lastIndexOf("/");
                const sub = i >= 0 ? name.slice(0, i) : "";
                const fname = i >= 0 ? name.slice(i + 1) : name;
                prevImg.src = api.apiURL(
                    `/view?filename=${encodeURIComponent(fname)}&type=input&subfolder=${encodeURIComponent(sub)}&rand=${Date.now()}`
                );
                prevBox.classList.remove("gkp-hide");
            };
            prevImg.onerror = () => prevBox.classList.add("gkp-hide");
            setPreview("none");

            const right = el("div", "gkp-right", main);
            const pHead = el("div", "gkp-row", right);
            const pLbl = el("div", "gkp-lbl", pHead);
            pLbl.textContent = "Prompt"; pLbl.style.flex = "1"; pLbl.style.marginBottom = "0";
            const lockBtn = el("button", "gkp-lock", pHead);
            const promptTa = el("textarea", "gkp-ta gkp-prompt", right);
            promptTa.placeholder = "Generated prompt appears here…";

            // bottom: status + buttons
            const bottom = el("div", "gkp-row", root);
            const statusEl = el("div", "gkp-status", bottom);
            const genBtn = el("button", "gkp-btn gkp-prime", bottom); genBtn.textContent = "✨ Generate";
            const regBtn = el("button", "gkp-btn", bottom); regBtn.textContent = "↻ Regenerate";
            const proBtn = el("button", "gkp-btn", bottom); proBtn.textContent = "Proceed ▶";
            [genBtn, regBtn, proBtn].forEach((b) => { b.style.maxWidth = "150px"; });

            // ------------------------------------------------ state sync
            const bind = (domEl, widget, ev = "input") => {
                if (!widget) return;
                domEl.addEventListener(ev, () => {
                    widget.value = domEl.type === "checkbox" ? domEl.checked : domEl.value;
                    widget.callback?.(widget.value);
                });
            };
            bind(keyIn, W.api_key); bind(cspTa, W.custom_system_prompt);
            bind(trigIn, W.trigger_words); bind(charTa, W.character);
            bind(taskTa, W.task); bind(promptTa, W.generated_prompt);
            bind(notesTa, W.image_notes);
            presetSel.addEventListener("change", () => {
                W.preset.value = presetSel.value; W.preset.callback?.(presetSel.value); paint();
            });
            modelSel.addEventListener("change", () => {
                W.model.value = modelSel.value; W.model.callback?.(modelSel.value);
            });
            imgSel.addEventListener("change", () => {
                W.image_file.value = imgSel.value; W.image_file.callback?.(imgSel.value);
                setPreview(imgSel.value);
            });

            const setMode = (m) => {
                W.mode.value = m; W.mode.callback?.(m); paint();
            };
            segT.onclick = () => setMode("text → prompt");
            segI.onclick = () => setMode("image → prompt");

            const setLock = (v) => {
                if (W.prompt_lock) { W.prompt_lock.value = v; W.prompt_lock.callback?.(v); }
                paint();
            };
            lockBtn.onclick = () => setLock(!W.prompt_lock?.value);

            // upload
            upBtn.onclick = () => upInput.click();
            upInput.onchange = async () => {
                const file = upInput.files?.[0];
                if (!file) return;
                status("⏳ Uploading…");
                try {
                    const fd = new FormData();
                    fd.append("image", file);
                    const resp = await api.fetchApi("/upload/image", { method: "POST", body: fd });
                    if (!resp.ok) throw new Error(`upload HTTP ${resp.status}`);
                    const data = await resp.json();
                    const name = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
                    if (![...imgSel.options].some((o) => o.value === name)) imgSel.add(new Option(name, name));
                    imgSel.value = name;
                    W.image_file.value = name; W.image_file.callback?.(name);
                    setPreview(name);
                    status("Image uploaded");
                } catch (e) { status("⚠ " + e.message); }
                upInput.value = "";
            };

            // ------------------------------------------------ paint/status
            const status = (m) => { statusEl.textContent = m ?? ""; };
            const paint = () => {
                const i2p = (W.mode?.value ?? "").startsWith("image");
                segT.classList.toggle("gkp-on", !i2p);
                segI.classList.toggle("gkp-on", i2p);
                taskBox.classList.toggle("gkp-hide", i2p);
                notesBox.classList.toggle("gkp-hide", !i2p);
                imgBox.classList.toggle("gkp-hide", !i2p);
                cspBox.classList.toggle("gkp-hide", W.preset?.value !== "Custom");
                const locked = !!W.prompt_lock?.value;
                lockBtn.textContent = locked ? "🔒" : "🔓";
                lockBtn.classList.toggle("gkp-on", locked);
                lockBtn.title = locked ? "Prompt locked — runs reuse it (click to unlock)"
                                       : "Prompt unlocked (click to lock)";
                promptTa.classList.toggle("gkp-locked", locked);
                if (!inReview && !busy) status(locked ? "🔒 Locked — queue runs reuse this prompt" : "");
            };
            const syncFromWidgets = () => {
                keyIn.value = W.api_key?.value ?? "";
                cspTa.value = W.custom_system_prompt?.value ?? "";
                trigIn.value = W.trigger_words?.value ?? "";
                charTa.value = W.character?.value ?? "";
                taskTa.value = W.task?.value ?? "";
                notesTa.value = W.image_notes?.value ?? "";
                promptTa.value = W.generated_prompt?.value ?? "";
                const setSel = (sel, val) => {
                    if (!val) return;
                    if (![...sel.options].some((o) => o.value === val)) sel.add(new Option(val, val));
                    sel.value = val;
                };
                setSel(presetSel, W.preset?.value);
                setSel(modelSel, W.model?.value);
                setSel(imgSel, W.image_file?.value);
                setPreview(W.image_file?.value ?? "none");
                paint();
            };

            node._gkp = {
                status,
                busy: (v) => { busy = v; genBtn.disabled = regBtn.disabled = v; },
                setPrompt: (t) => {
                    promptTa.value = t;
                    if (W.generated_prompt) { W.generated_prompt.value = t; W.generated_prompt.callback?.(t); }
                },
                review: (on) => {
                    inReview = on; busy = false;
                    genBtn.disabled = on; regBtn.disabled = false; proBtn.disabled = false;
                    if (on) status("👀 Review: edit / ↻ / Proceed");
                    else paint();
                },
            };

            // ------------------------------------------------ actions
            const collectValues = () => ({
                api_key: W.api_key?.value ?? "",
                task: (W.mode?.value ?? "").startsWith("image")
                    ? (W.image_notes?.value ?? "")
                    : (W.task?.value ?? ""),
                character: W.character?.value ?? "",
                trigger_words: W.trigger_words?.value ?? "",
                preset: W.preset?.value ?? "Custom",
                custom_system_prompt: W.custom_system_prompt?.value ?? "",
                model: W.model?.value ?? "",
            });
            const postReview = (payload) =>
                api.fetchApi("/grok_prompter/review", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ node_id: node.id, ...payload }),
                });

            genBtn.onclick = () => {
                if (inReview || busy) return;
                setLock(false);
                node._gkp.busy(true);
                status("⏳ Calling Grok…");
                app.queuePrompt(0, 1);
            };

            regBtn.onclick = async () => {
                if (busy) return;
                if (inReview) {
                    status("⏳ Regenerating…");
                    postReview({ action: "regenerate", values: collectValues() });
                    return;
                }
                node._gkp.busy(true);
                status("⏳ Regenerating (standalone)…");
                try {
                    const resp = await api.fetchApi("/grok_prompter/generate", {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            node_id: node.id,
                            mode: W.mode?.value ?? "",
                            image_file: W.image_file?.value ?? "none",
                            values: collectValues(),
                        }),
                    });
                    const data = await resp.json();
                    if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
                    node._gkp.setPrompt(data.prompt);
                    status("Done — edit or Proceed to lock");
                } catch (e) { status("⚠ " + e.message); }
                node._gkp.busy(false);
            };

            proBtn.onclick = () => {
                const text = promptTa.value ?? "";
                if (!text.trim()) { status("⚠ Prompt field is empty"); return; }
                if (inReview) postReview({ action: "approve", text });
                inReview = false;
                setLock(true);
                status("▶ Proceeding");
            };

            // ------------------------------------------------ models refresh
            const refreshModels = async () => {
                try {
                    const resp = await api.fetchApi("/grok_prompter/models", {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ api_key: W.api_key?.value ?? "" }),
                    });
                    const data = await resp.json();
                    if (!data.models?.length) return;
                    const saved = W.model?.value || modelSel.value;
                    const list = data.models.includes(saved) || !saved
                        ? data.models
                        : [saved, ...data.models];  // keep the saved choice even if absent
                    W.model.options.values = list;
                    modelSel.innerHTML = "";
                    list.forEach((v) => modelSel.add(new Option(v, v)));
                    modelSel.value = saved || list[0];
                    W.model.value = modelSel.value;  // never silently switch a saved model
                } catch (e) { /* keep list */ }
            };
            let kt = null;
            keyIn.addEventListener("input", () => { clearTimeout(kt); kt = setTimeout(refreshModels, 900); });
            setTimeout(refreshModels, 1500);

            // ------------------------------------------------ mount
            // Let ComfyUI distribute free node space to the DOM widget natively:
            // no computeSize / onResize overrides — that's what caused the growth loop.
            root.style.minHeight = "340px";
            node.addDOMWidget("gkp_ui", "div", root, {
                serialize: false,
                getMinHeight: () => 340,
            });

            // hide ANY widget that is not ours, incl. companions added after creation
            const sweep = () => {
                (node.widgets ?? []).forEach((wd) => {
                    if (wd.name !== "gkp_ui" && wd.type !== "converted-widget") {
                        wd.origType = wd.type;
                        wd.type = "converted-widget";
                        wd.hidden = true;
                        wd.computeSize = () => [0, -4];
                        const elx = wd.element || wd.inputEl;
                        if (elx) elx.style.display = "none";
                    }
                });
            };
            sweep();
            setTimeout(sweep, 200);

            node.setSize([760, 460]);
            setTimeout(syncFromWidgets, 100);

            const onConfigure = node.onConfigure;
            node.onConfigure = function () {
                onConfigure?.apply(this, arguments);
                setTimeout(syncFromWidgets, 100);
            };

            return r;
        };
    },
});
