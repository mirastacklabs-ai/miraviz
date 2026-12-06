// Base stylesheet (static; colours come from the theme's --mv-* custom properties, so light and dark share it).
export const BASE_CSS =
  "*{box-sizing:border-box}" +
  "body{margin:0;padding:var(--mv-space-gap);background:var(--mv-color-background);color:var(--mv-color-text);" +
  "font-family:var(--mv-font-sans);font-size:var(--mv-font-sizeBase)}" +
  ".mv-header{margin-bottom:var(--mv-space-gap)}" +
  ".mv-header h1{margin:0 0 4px;font-size:var(--mv-font-sizeTitle)}" +
  ".mv-ask{margin:0 0 4px}" +
  ".mv-meta{margin:0;color:var(--mv-color-textMuted);font-size:var(--mv-font-sizeSmall)}" +
  ".mv-controls{margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}" +
  ".mv-controls input{width:15em}" +
  ".mv-preset.mv-active{font-weight:700}" +
  ".mv-hidden{display:none}" +
  ".mv-status{color:var(--mv-color-textMuted);font-size:var(--mv-font-sizeSmall)}" +
  ".mv-panel-controls{display:flex;gap:8px;align-items:center;margin-bottom:4px}" +
  ".mv-truncated{color:var(--mv-color-warning);font-size:var(--mv-font-sizeSmall)}" +
  ".mv-truncated:empty{display:none}" +
  ".mv-grid{display:grid;grid-template-columns:repeat(var(--mv-columns,1),minmax(0,1fr));gap:var(--mv-space-gap)}" +
  "@media (max-width:900px){.mv-grid{grid-template-columns:repeat(min(var(--mv-columns,1),2),minmax(0,1fr))}}" +
  "@media (max-width:560px){.mv-grid{grid-template-columns:minmax(0,1fr)}}" +
  ".mv-panel{background:var(--mv-color-surface);border:1px solid var(--mv-color-border);" +
  "border-radius:var(--mv-radius);padding:var(--mv-space-panelPadding);min-width:0}" +
  ".mv-panel h2{margin:0 0 2px;font-size:var(--mv-font-sizeBase)}" +
  ".mv-rationale{margin:0 0 6px;color:var(--mv-color-textMuted);font-size:var(--mv-font-sizeSmall)}" +
  ".mv-notices .mv-notice{margin:0 0 4px;color:var(--mv-color-warning);font-size:var(--mv-font-sizeSmall)}" +
  ".mv-body{position:relative;width:100%}" +
  ".mv-error{color:var(--mv-color-error)}" +
  ".mv-loading{color:var(--mv-color-textMuted)}";
