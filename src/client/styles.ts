export const CSS = `
.dto-root {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 420px;
  /* The host theme's border tokens are barely visible at panel scale. Derive
     stronger outlines from the primary label color so they stay readable in
     both light and dark themes without hard-coding a light-only gray. */
  --dto-border-l1: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 30%, transparent);
  --dto-border-l2: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 50%, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-base, #ffffff);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  overflow: hidden;
}
.dto-root *, .dto-root *::before, .dto-root *::after { box-sizing: border-box; }
.dto-loading, .dto-error {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px;
  color: var(--dsw-alias-label-secondary, #667085);
  text-align: center;
}
.dto-error { color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1));
  flex: none;
  min-height: 48px;
  background: var(--dsw-alias-bg-base, #fff);
}
.dto-toolbar-title { font-weight: 650; font-size: 14px; display: flex; align-items: center; gap: 7px; }
.dto-toolbar-title svg { color: var(--dsw-alias-brand-primary, #2f6fed); flex: none; }
.dto-toolbar-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.dto-spacer { flex: 1; }
.dto-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background .12s ease, border-color .12s ease, opacity .12s ease;
}
.dto-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: var(--dto-border-l2, rgba(16,24,40,.22)); }
.dto-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.dto-btn:disabled { opacity: .45; cursor: not-allowed; }
.dto-btn-primary {
  background: var(--dsw-alias-brand-primary, #2f6fed);
  border-color: var(--dsw-alias-brand-primary, #2f6fed);
  color: #fff;
}
.dto-btn-primary:hover:not(:disabled) { filter: brightness(0.95); background: var(--dsw-alias-brand-primary, #2f6fed); border-color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-btn-ghost { background: transparent; border-color: transparent; }
.dto-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: transparent; }
.dto-btn-danger { color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-btn-sm { min-height: 25px; padding: 0 8px; font-size: 12px; border-radius: 7px; }
.dto-btn-icon { min-width: 28px; padding: 0 6px; font-size: 14px; line-height: 1; }
.dto-icon-btn {
  appearance: none; border: 0; background: transparent; color: inherit;
  width: 24px; height: 24px; border-radius: 6px; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; font-size: 13px;
}
.dto-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #eef1f5); }
.dto-icon-btn:disabled { opacity: .35; cursor: not-allowed; }
.dto-input, .dto-textarea, .dto-select {
  width: 100%;
  font: inherit;
  color: var(--dsw-alias-label-primary, #1f2328);
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 8px;
  padding: 7px 9px;
  outline: none;
}
.dto-input:focus, .dto-textarea:focus, .dto-select:focus { border-color: var(--dsw-alias-brand-primary, #2f6fed); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 16%, transparent); }
.dto-textarea { resize: vertical; min-height: 72px; line-height: 1.55; }
.dto-input::placeholder, .dto-textarea::placeholder { color: var(--dsw-alias-label-secondary, #98a2b3); }
.dto-field { display: flex; flex-direction: column; gap: 5px; margin-bottom: 12px; }
.dto-field > label, .dto-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #667085); font-weight: 550; display: flex; align-items: center; gap: 6px; }
.dto-hint { font-size: 11.5px; color: var(--dsw-alias-label-secondary, #667085); line-height: 1.5; }
.dto-badge {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 6px; border-radius: 999px; font-size: 10.5px; line-height: 1.55;
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12));
  background: var(--dsw-alias-bg-layer-2, #eef1f5);
  color: var(--dsw-alias-label-secondary, #667085);
  white-space: nowrap;
}
.dto-badge-primary { color: var(--dsw-alias-brand-primary, #2f6fed); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 9%, transparent); }
.dto-badge-success { color: var(--dsw-alias-state-success-primary, #067647); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #067647) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #067647) 8%, transparent); }
.dto-badge-warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 8%, transparent); }
.dto-badge-error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 8%, transparent); }
.dto-content { flex: 1; min-height: 0; overflow: auto; }
.dto-home { padding: 14px 14px 24px; display: flex; flex-direction: column; gap: 16px; }
.dto-hero { padding: 4px 2px 0; }
.dto-hero h2 { font-size: 17px; margin: 0 0 4px; font-weight: 650; letter-spacing: -.01em; }
.dto-hero p { margin: 0; color: var(--dsw-alias-label-secondary, #667085); font-size: 12.5px; }
.dto-notice { padding: 9px 10px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 9px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; }
.dto-notice-warn { color: var(--dsw-alias-state-warn-primary, #b54708); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 7%, transparent); }
.dto-notice-error { color: var(--dsw-alias-state-error-primary, #b42318); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 7%, transparent); }
.dto-section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.dto-section-head h3 { margin: 0; font-size: 13px; font-weight: 650; }
.dto-section-head .dto-hint { margin-left: auto; text-align: right; }
.dto-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
.dto-card {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12));
  border-radius: 11px; background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  min-height: 118px; position: relative;
}
.dto-card-active { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 65%, transparent); }
.dto-card-main { flex: 1; cursor: pointer; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.dto-card-main:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 2px; border-radius: 7px; }
.dto-card-name { font-weight: 650; font-size: 13.5px; overflow-wrap: anywhere; }
.dto-card-desc { color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.dto-card-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; color: var(--dsw-alias-label-secondary, #667085); font-size: 11.5px; }
.dto-card-actions { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; padding-top: 2px; }
.dto-empty {
  border: 1px dashed var(--dto-border-l2, rgba(16,24,40,.2));
  border-radius: 11px; padding: 22px 16px; text-align: center; color: var(--dsw-alias-label-secondary, #667085);
}
.dto-empty strong { display: block; color: var(--dsw-alias-label-primary, #1f2328); margin-bottom: 4px; font-weight: 600; }
.dto-live-card { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 11px; background: var(--dsw-alias-bg-base, #fff); overflow: hidden; }
.dto-live-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); flex-wrap: wrap; }
.dto-live-title { font-weight: 650; }
.dto-live-body { padding: 8px 12px 10px; display: flex; flex-direction: column; gap: 2px; }
.dto-live-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.07)); flex-wrap: wrap; }
.dto-live-row:last-child { border-bottom: 0; }
.dto-live-name { font-weight: 550; min-width: 82px; }
.dto-live-model { color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; overflow-wrap: anywhere; }
.dto-live-actions { margin-left: auto; display: flex; gap: 4px; flex-wrap: wrap; }
.dto-editor { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dto-editor-head { padding: 10px 12px 0; display: flex; flex-direction: column; gap: 8px; flex: none; }
.dto-editor-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dto-name-input { flex: 1; min-width: 140px; font-size: 14px; font-weight: 600; }
.dto-desc-input { margin-top: -2px; }
.dto-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); padding: 0 4px; margin-top: 2px; }
.dto-tab {
  appearance: none; background: transparent; border: 0; border-bottom: 2px solid transparent;
  color: var(--dsw-alias-label-secondary, #667085); font: inherit; font-size: 12.5px;
  padding: 8px 10px; cursor: pointer; margin-bottom: -1px;
}
.dto-tab:hover { color: var(--dsw-alias-label-primary, #1f2328); }
.dto-tab.dto-tab-active { color: var(--dsw-alias-brand-primary, #2f6fed); border-bottom-color: var(--dsw-alias-brand-primary, #2f6fed); font-weight: 600; }
.dto-editor-body { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
.dto-map-shell { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.dto-map-toolbar { display: flex; align-items: center; gap: 6px; padding: 8px 12px; flex-wrap: wrap; flex: none; }
.dto-map-toolbar .dto-hint { flex: 1; min-width: 80px; }
.dto-map-viewport {
  flex: 1; min-height: 210px; overflow: hidden; position: relative;
  margin: 0 10px 10px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1));
  border-radius: 11px;
  background:
    radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--dsw-alias-label-secondary, #667085) 16%, transparent) 1px, transparent 0) 0 0 / 18px 18px,
    var(--dsw-alias-bg-layer-1, #f7f8fa);
  cursor: grab;
  touch-action: none;
}
.dto-map-viewport.dragging { cursor: grabbing; }
.dto-map-stage { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
.dto-map-svg { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
.dto-map-link { stroke: var(--dto-border-l2, rgba(16,24,40,.22)); stroke-width: 1.4; fill: none; }
.dto-map-node {
  position: absolute; border-radius: 10px;
  background: var(--dsw-alias-bg-base, #fff);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  box-shadow: 0 1px 3px rgba(16,24,40,.06), 0 4px 12px rgba(16,24,40,.04);
  color: var(--dsw-alias-label-primary, #1f2328);
  padding: 8px 9px; cursor: pointer; user-select: none;
  display: flex; flex-direction: column; gap: 3px; overflow: hidden;
  transition: border-color .12s ease, box-shadow .12s ease;
}
.dto-map-node:hover { border-color: var(--dto-border-l2, rgba(16,24,40,.26)); }
.dto-map-node.dto-selected { border-color: var(--dsw-alias-brand-primary, #2f6fed); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 20%, transparent), 0 4px 12px rgba(16,24,40,.08); }
.dto-map-node[draggable="true"] { cursor: grab; }
.dto-node-root { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 8%, var(--dsw-alias-bg-base, #fff)); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #2f6fed) 50%, transparent); }
.dto-node-group { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-style: dashed; }
.dto-node-group .dto-node-title { font-weight: 600; }
.dto-node-head { display: flex; align-items: center; gap: 4px; min-width: 0; }
.dto-node-title { font-weight: 600; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
.dto-node-role { font-size: 11px; line-height: 1.38; color: var(--dsw-alias-label-secondary, #667085); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.dto-node-meta { margin-top: auto; display: flex; align-items: center; gap: 4px; flex-wrap: wrap; font-size: 10.5px; color: var(--dsw-alias-label-secondary, #667085); min-width: 0; }
.dto-node-model { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.dto-node-running { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary, #12b76a); flex: none; }
.dto-node-plus { margin-left: auto; }
.dto-node-count { font-size: 10.5px; color: var(--dsw-alias-label-secondary, #667085); font-weight: 400; white-space: nowrap; }
.dto-zoom-controls { display: flex; align-items: center; gap: 2px; margin-left: auto; }
.dto-prompt-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 12px; gap: 8px; overflow: auto; }
.dto-prompt-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dto-prompt-head .dto-hint { flex: 1; min-width: 90px; }
.dto-prompt-area {
  flex: 1; min-height: 300px; width: 100%; resize: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; line-height: 1.6; tab-size: 2;
  background: var(--dsw-alias-bg-layer-1, #f7f8fa);
  color: var(--dsw-alias-label-primary, #1f2328);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 9px; padding: 10px; outline: none;
}
.dto-prompt-area:focus { border-color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-modal-backdrop {
  position: absolute; inset: 0; z-index: 50;
  background: rgba(15,23,42,.38);
  display: flex; align-items: center; justify-content: center; padding: 14px;
}
.dto-modal {
  width: min(100%, 520px); max-height: 88%; min-height: 0;
  background: var(--dsw-alias-bg-base, #fff);
  border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14));
  border-radius: 13px;
  box-shadow: 0 18px 50px rgba(15,23,42,.22);
  display: flex; flex-direction: column; overflow: hidden;
}
.dto-modal-wide { width: min(100%, 620px); }
.dto-modal-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); flex: none; }
.dto-modal-title { font-weight: 650; font-size: 14px; flex: 1; }
.dto-modal-body { padding: 12px 14px; overflow: auto; min-height: 0; flex: 1; }
.dto-modal-foot { padding: 10px 14px; border-top: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); display: flex; gap: 8px; justify-content: flex-end; align-items: center; flex-wrap: wrap; flex: none; }
.dto-modal-foot .dto-hint { margin-right: auto; }
.dto-chain { display: flex; flex-direction: column; gap: 6px; }
.dto-chain-empty { padding: 9px 10px; border: 1px dashed var(--dto-border-l2, rgba(16,24,40,.2)); border-radius: 8px; color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; line-height: 1.5; }
.dto-chain-item { display: flex; align-items: center; gap: 6px; padding: 6px 7px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-chain-index { width: 18px; height: 18px; border-radius: 50%; flex: none; display: inline-flex; align-items: center; justify-content: center; background: var(--dsw-alias-bg-layer-2, #eef1f5); color: var(--dsw-alias-label-secondary, #667085); font-size: 10.5px; font-weight: 600; }
.dto-chain-label { flex: 1; min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
.dto-chain-pick {
  appearance: none; display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  margin: -2px 0; padding: 3px 6px; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: inherit; font: inherit; font-size: 12px; text-align: left;
  cursor: pointer; transition: background .12s ease, border-color .12s ease;
}
.dto-chain-pick:hover { background: var(--dsw-alias-bg-base, #fff); border-color: var(--dto-border-l2, rgba(16,24,40,.36)); }
.dto-chain-pick:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.dto-chain-label small { display: block; color: var(--dsw-alias-label-secondary, #667085); font-size: 10.5px; }
.dto-chain-actions { display: flex; gap: 1px; flex: none; }
.dto-chain-add { margin-top: 6px; }
.dto-inspector { display: flex; flex-direction: column; gap: 2px; }
.dto-inspector-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10px; }
.dto-live-box { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 9px; padding: 9px 10px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); margin-bottom: 12px; }
.dto-live-box-title { font-weight: 600; font-size: 12px; margin-bottom: 5px; display: flex; align-items: center; gap: 6px; }
.dto-live-box-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.dto-live-box-actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.dto-model-picker { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.dto-model-picker-list { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; max-height: 330px; padding-right: 2px; }
.dto-model-group-label { font-size: 11px; font-weight: 650; color: var(--dsw-alias-label-secondary, #667085); padding: 8px 4px 3px; text-transform: none; letter-spacing: .02em; }
.dto-model-row { border: 1px solid transparent; border-radius: 8px; background: transparent; padding: 6px 7px; cursor: pointer; text-align: left; font: inherit; color: inherit; display: flex; flex-direction: column; gap: 2px; }
.dto-model-row:hover, .dto-model-row.dto-model-row-active { background: var(--dsw-alias-bg-layer-2, #eef1f5); border-color: var(--dto-border-l1, rgba(16,24,40,.1)); }
.dto-model-name { font-weight: 550; font-size: 12.5px; }
.dto-model-sub { font-size: 11px; color: var(--dsw-alias-label-secondary, #667085); overflow-wrap: anywhere; }
.dto-effort-row { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 0 6px 7px; }
.dto-effort-chip { appearance: none; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.14)); background: var(--dsw-alias-bg-base, #fff); color: inherit; border-radius: 7px; padding: 3px 8px; font: inherit; font-size: 11.5px; cursor: pointer; }
.dto-effort-chip:hover { border-color: var(--dsw-alias-brand-primary, #2f6fed); color: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-diff-box { border: 1px solid var(--dto-border-l1, rgba(16,24,40,.12)); border-radius: 8px; overflow: auto; max-height: 300px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; line-height: 1.55; }
.dto-diff-line { white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 8px; min-height: 18px; }
.dto-diff-add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #12b76a) 14%, transparent); color: var(--dsw-alias-state-success-primary, #067647); }
.dto-diff-del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d92d20) 11%, transparent); color: var(--dsw-alias-state-error-primary, #b42318); }
.dto-diff-same { color: var(--dsw-alias-label-secondary, #667085); }
.dto-change-list { margin: 0 0 10px; padding-left: 18px; color: var(--dsw-alias-label-secondary, #667085); font-size: 12px; }
.dto-change-list li { margin: 2px 0; overflow-wrap: anywhere; }
.dto-status-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary, #98a2b3); }
.dto-status-dot.fallback { background: var(--dsw-alias-state-warn-primary, #f79009); }
.dto-status-dot.pinned { background: var(--dsw-alias-brand-primary, #2f6fed); }
.dto-status-dot.primary { background: var(--dsw-alias-state-success-primary, #12b76a); }
.dto-toast {
  position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%);
  z-index: 80; max-width: min(92%, 460px);
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; border-radius: 9px;
  background: var(--dsw-alias-bg-overlay, #1f2937);
  color: #fff; font-size: 12px; box-shadow: 0 8px 24px rgba(15,23,42,.25);
  overflow-wrap: anywhere;
}
.dto-toast.error { background: var(--dsw-alias-state-error-primary, #b42318); }
.dto-toast.success { background: var(--dsw-alias-state-success-primary, #067647); }
.dto-inline-error { color: var(--dsw-alias-state-error-primary, #b42318); font-size: 12px; overflow-wrap: anywhere; }
.dto-hidden { display: none !important; }
.dto-auto-follow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 12px; padding: 9px 11px; border: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); border-radius: 10px; background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-switch { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); cursor: pointer; user-select: none; }
.dto-switch input { width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary, #2f6fed); cursor: pointer; }
.dto-session-sync-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: space-between; margin-bottom: 8px; padding: 9px 11px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b54708) 7%, transparent); color: var(--dsw-alias-state-warn-primary, #b54708); font-size: 12px; overflow-wrap: anywhere; }
.dto-live-footer { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 9px 12px; border-top: 1px solid var(--dto-border-l1, rgba(16,24,40,.1)); background: var(--dsw-alias-bg-layer-1, #f7f8fa); }
.dto-live-footer .dto-hint { flex-basis: 100%; }
@media (max-width: 520px) {
  .dto-inspector-grid { grid-template-columns: 1fr; }
  .dto-toolbar { padding: 8px 9px; }
  .dto-home { padding: 10px 10px 20px; }
}
`
