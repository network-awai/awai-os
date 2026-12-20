export function mountWorkspace(root: HTMLElement, title: string, types: string[], port: { read: () => Promise<{ note: string; kind: string; pinned: boolean; revision: number }>; write: (state: { note: string; kind: string; pinned: boolean; expectedRevision: number }) => Promise<unknown> }, en: boolean): void {
  const doc = root.ownerDocument;
  const t = (ja: string, e: string) => en ? e : ja;
  const prefix = "ws-"+crypto.randomUUID();
  let revision = 0;
  let busy = false;

  const form = doc.createElement("form");
  form.className="itonami-workspace";
  form.setAttribute("aria-label", t("アプリワークスペース", "App workspace"));
  const h = doc.createElement("h2");
  h.textContent = title;
  form.appendChild(h);

  const typeLabel = doc.createElement("label");
  typeLabel.htmlFor = prefix+"-type";
  typeLabel.textContent = t("オブジェクト種別", "Object type");
  const sel = doc.createElement("select");
  sel.id = prefix+"-type";
  types.forEach((tp, i) => { const o = doc.createElement("option"); o.value = tp; o.textContent = tp; if (i === 0) o.selected = true; sel.appendChild(o); });
  form.appendChild(typeLabel);
  form.appendChild(sel);

  const noteLabel = doc.createElement("label");
  noteLabel.htmlFor = prefix+"-note";
  noteLabel.textContent = t("メモ（最大2048文字）", "Note (max 2048 chars)");
  const ta = doc.createElement("textarea");
  ta.id = prefix+"-note";
  ta.maxLength = 2048;
  ta.rows = 6;
  form.appendChild(noteLabel);
  form.appendChild(ta);

  const pinLabel = doc.createElement("label");
  pinLabel.htmlFor = prefix+"-pin";
  const cb = doc.createElement("input");
  cb.type = "checkbox";
  cb.id = prefix+"-pin";
  pinLabel.appendChild(cb);
  pinLabel.appendChild(doc.createTextNode(t("ピン留め", "Pin")));
  form.appendChild(pinLabel);

  const btn = doc.createElement("button");
  btn.type = "submit";
  btn.textContent = t("保存", "Save");
  form.appendChild(btn);

  const status = doc.createElement("p");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.appendChild(status);

  btn.disabled = sel.disabled = ta.disabled = cb.disabled = true;
  let ready=false;
  const load = async () => {
    status.textContent = t("読み込み中…", "Loading…");
    try {
      const s = await port.read();
      revision = s.revision;
      ready=true;
      btn.disabled = sel.disabled = ta.disabled = cb.disabled = false;
      ta.value = s.note;
      cb.checked = s.pinned;
      const idx = types.indexOf(s.kind);
      if (idx >= 0) sel.selectedIndex = idx;
      status.textContent = t("読み込み完了", "Loaded");
    } catch {
      status.textContent = t("読み込みに失敗", "Load failed");
    }
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy || !ready) return;
    busy = true;
    btn.disabled = sel.disabled = ta.disabled = cb.disabled = true;
    status.textContent = t("保存中…", "Saving…");
    try {
      await port.write({ note: ta.value, kind: sel.value, pinned: cb.checked, expectedRevision: revision });
      revision++;
      status.textContent = t("保存しました", "Saved");
    } catch {
      status.textContent = t("競合または保存失敗 — 未保存の編集は保持されます", "Conflict or save failed — unsaved edits preserved");
    } finally {
      busy = false;
      btn.disabled = sel.disabled = ta.disabled = cb.disabled = false;
    }
  });

  root.appendChild(form);
  load();
}
