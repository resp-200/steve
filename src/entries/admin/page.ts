/**
 * Steve 管理后台单页（steve-serve 的 /admin 视图，由后端原样返回本字符串）。
 *
 * 约束：
 * - 无任何外部资源：纯 HTML + CSS + 原生 JS，图标用内联 SVG（同一套 1.5 描边细线图标）。
 * - 整个页面是 TS 模板字符串常量，因此内部 JS 不使用反引号与美元花括号插值，
 *   字符串拼接一律用双引号加号拼接；CSS 中同样不出现反引号。
 * - 后端不会做占位符替换，所有数据都通过 /admin/api/* 动态获取。
 */
export const ADMIN_PAGE: string = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Steve 管理后台</title>
<script>
(function () {
  try {
    var stored = localStorage.getItem("steve-admin-theme");
    if (stored !== "light" && stored !== "dark") {
      stored = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    document.documentElement.dataset.theme = stored;
  } catch (error) {
    document.documentElement.dataset.theme = "light";
  }
})();
</script>
<style>
:root {
  color-scheme: light;
  /* 文档感浅色：近白底、暖灰文字、单一墨绿强调色；分区只靠细线，留白充足 */
  --bg: #ffffff;
  --bg-elevated: #ffffff;
  --bg-subtle: #f7f7f6;
  --bg-sidebar: #fbfbfb;
  --bg-hover: #f2f2f0;
  --bg-active: #e9e8e4;
  --text: #1c1c1b;
  --text-muted: #62605b;
  --text-faint: #6f6d67;
  --border: #e8e7e4;
  --border-strong: #d6d4cf;
  --primary: #2a5c4a;
  --primary-hover: #214a3c;
  --primary-soft: #eaf1ee;
  --on-primary: #ffffff;
  --danger: #a8322a;
  --danger-hover: #8a2822;
  --danger-soft: #f9eeec;
  --success: #2a6b46;
  --success-soft: #ecf4ef;
  --warning: #8a6116;
  --warning-soft: #f8f1e3;
  --shadow: none;
  --shadow-lg: 0 12px 32px rgba(28, 28, 27, 0.14);
  --radius: 8px;
  --radius-sm: 8px;
  --topbar-h: 52px;
  --sidebar-w: 216px;
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  /* 执行轨迹时间轴：低饱和度的事件色，只在这里用 */
  --tl-user: #3f7fb5;
  --tl-trigger: #a0568f;
  --tl-thinking: #6f6bb3;
  --tl-text: #2f8a63;
  --tl-tool: #b07a1f;
  --tl-failed: #a8322a;
  --tl-compaction: #8a8880;
}
[data-theme="dark"] {
  color-scheme: dark;
  --bg: #141413;
  --bg-elevated: #1c1c1b;
  --bg-subtle: #242422;
  --bg-sidebar: #171716;
  --bg-hover: #2a2a28;
  --bg-active: #33332f;
  --text: #e8e7e3;
  --text-muted: #a8a69f;
  --text-faint: #93918a;
  --border: #2e2e2b;
  --border-strong: #42423e;
  --primary: #74b598;
  --primary-hover: #8fc7ad;
  --primary-soft: #1a2a23;
  --on-primary: #0e1a14;
  --danger: #e58a82;
  --danger-hover: #f0a39c;
  --danger-soft: #2e1a19;
  --success: #6fc497;
  --success-soft: #15261d;
  --warning: #d9ad5b;
  --warning-soft: #2a2214;
  --shadow: none;
  --shadow-lg: 0 16px 40px rgba(0, 0, 0, 0.5);
  --tl-user: #6b9fd0;
  --tl-trigger: #c583b3;
  --tl-thinking: #9b97d6;
  --tl-text: #5fb58a;
  --tl-tool: #d2a652;
  --tl-failed: #e58a82;
  --tl-compaction: #9a988f;
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font);
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
[hidden] { display: none !important; }
a { color: var(--primary); text-decoration: none; }
a:hover { text-decoration: underline; }
h1, h2, h3, p { margin: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
button { cursor: pointer; }
::selection { background: var(--primary-soft); color: var(--text); }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 6px; border: 2px solid transparent; background-clip: padding-box; }
::-webkit-scrollbar-track { background: transparent; }
:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}

/* ---------- 图标：同一套 1.5 描边细线图标，尺寸由 --icon-size 决定 ---------- */
.icon {
  --icon-size: 16px;
  display: block;
  width: var(--icon-size, 16px);
  height: var(--icon-size, 16px);
  flex: 0 0 auto;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.icon-sm { --icon-size: 14px; }
.icon-lg { --icon-size: 20px; }

/* ---------- 顶栏 ---------- */
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: var(--topbar-h);
  padding: 0 16px;
  background: var(--bg-elevated);
  border-bottom: 1px solid var(--border);
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0;
}
.brand-name { font-size: 14px; font-weight: 600; white-space: nowrap; }
.brand-ver {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 6px;
  line-height: 18px;
  white-space: nowrap;
}
.topbar-actions { display: flex; align-items: center; gap: 6px; }
.conn { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); padding: 0 6px 0 2px; white-space: nowrap; }
.conn-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-faint); transition: background 0.2s; }
.conn[data-state="ok"] .conn-dot { background: var(--success); }
.conn[data-state="bad"] .conn-dot { background: var(--danger); }
.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  line-height: 1;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.icon-btn:hover { background: var(--bg-hover); color: var(--text); }
.nav-toggle { display: none; }

/* ---------- 错误条 ---------- */
.error-bar {
  position: sticky;
  top: var(--topbar-h);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  background: var(--danger-soft);
  color: var(--danger);
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
.error-bar .msg { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.error-bar button {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  border-radius: 4px;
}
.error-bar button:hover { background: var(--bg-hover); }

/* ---------- 布局 ---------- */
.shell { display: flex; align-items: flex-start; min-height: calc(100vh - var(--topbar-h)); }
.sidebar {
  position: sticky;
  top: var(--topbar-h);
  flex: 0 0 var(--sidebar-w);
  width: var(--sidebar-w);
  height: calc(100vh - var(--topbar-h));
  overflow-y: auto;
  padding: 14px 8px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
}
.nav-group-label { font-size: 11px; color: var(--text-faint); letter-spacing: 0.08em; padding: 4px 10px 6px; }
.nav { display: flex; flex-direction: column; gap: 1px; }
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: 13.5px;
  font-weight: 500;
  text-decoration: none;
  transition: background 0.15s, color 0.15s;
}
.nav-item:hover { background: var(--bg-hover); color: var(--text); text-decoration: none; }
.nav-item.active { background: var(--bg-active); color: var(--text); font-weight: 600; }
.nav-icon { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; color: var(--text-faint); }
.nav-item.active .nav-icon { color: var(--primary); }
.nav-foot { margin-top: 16px; padding: 10px 10px 0; font-size: 11px; color: var(--text-faint); border-top: 1px solid var(--border); line-height: 1.6; }
.main { flex: 1 1 auto; min-width: 0; width: 100%; max-width: 1180px; margin: 0 auto; padding: 24px 28px 64px; }
.scrim { display: none; }

/* ---------- 页面与卡片 ---------- */
.view { animation: viewIn 0.18s ease-out; }
@keyframes viewIn { from { opacity: 0; } to { opacity: 1; } }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; padding-bottom: 16px; border-bottom: 1px solid var(--border); }
.page-title { font-size: 20px; font-weight: 650; letter-spacing: -0.01em; line-height: 1.3; }
.page-desc { margin-top: 6px; color: var(--text-muted); font-size: 13px; max-width: 760px; }
.page-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.card { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); }
.card-pad { padding: 18px 20px; }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.card-title { font-size: 14px; font-weight: 600; }
.card-sub { font-size: 12.5px; color: var(--text-muted); margin-top: 3px; }
/* 网关：每个渠道一张可折叠卡片，默认收起，只留标题与状态徽章 */
.gw-card > summary { list-style: none; cursor: pointer; display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.gw-card > summary::-webkit-details-marker { display: none; }
.gw-card > summary::marker { content: ""; }
.gw-card > summary:hover .card-title { color: var(--primary); }
.gw-summary-text { min-width: 0; }
.gw-chevron { flex: none; width: 8px; height: 8px; margin: 7px 2px 0 0; border-right: 1.5px solid var(--text-muted); border-bottom: 1.5px solid var(--text-muted); transform: rotate(-45deg); transition: transform .15s ease; }
.gw-card[open] > summary .gw-chevron { transform: rotate(45deg); }
.gw-body { margin-top: 16px; }
.mt { margin-top: 16px; }
.stack { display: flex; flex-direction: column; gap: 16px; margin-top: 16px; }
.muted { color: var(--text-muted); }
.faint { color: var(--text-faint); }
.small { font-size: 12px; }
.mono { font-family: var(--mono); }
.row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.spacer { flex: 1; }
.mcp-row { align-items: flex-start; justify-content: space-between; padding: 12px 0; border-top: 1px solid var(--border); gap: 14px; }
.mcp-row:first-child { border-top: 0; padding-top: 0; }
.mcp-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 260px; }
.mcp-main .mono { word-break: break-all; }
.mcp-actions { display: flex; gap: 6px; flex: 0 0 auto; }
.skill-row { cursor: pointer; }
.skill-row:hover .skill-name { text-decoration: underline; }
.skill-name { font-weight: 600; }
.skill-desc { color: var(--text-muted); }
.pre-block { white-space: pre-wrap; word-break: break-word; background: var(--bg-subtle); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; margin: 0; max-height: 420px; overflow: auto; }
.plain-list { margin: 0; padding-left: 18px; font-size: 13px; color: var(--text-muted); line-height: 1.7; }
.plain-list li { margin: 0; }
.trace-run { border-top: 1px solid var(--border); padding-top: 14px; margin-top: 14px; }
.trace-run:first-of-type { border-top: 0; padding-top: 0; margin-top: 0; }
.trace-run-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.trace-run-output { margin-top: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.trace-clip { margin-top: 4px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.trace-turn { border-left: 1px solid var(--border); padding: 8px 0 8px 12px; margin-top: 10px; }
.trace-turn-head { font-size: 12px; color: var(--text-faint); font-family: var(--mono); }
.trace-text { margin-top: 6px; white-space: pre-wrap; word-break: break-word; }
.trace-tools { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.trace-tool { border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 10px; background: var(--bg-elevated); }
.trace-tool > summary { cursor: pointer; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.trace-label { margin-top: 8px; font-size: 11.5px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--text-faint); }
.trace-tool .pre-block { margin-top: 4px; max-height: 320px; }
.approval-card { display: flex; flex-direction: column; gap: 8px; }
.approval-card .card-sub { margin-top: 0; overflow-wrap: anywhere; }
.perm-level { align-items: flex-start; padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius); font-weight: 400; }
.perm-level:hover { background: var(--bg-hover); }
.perm-level input { margin-top: 3px; }
.perm-dir { justify-content: space-between; padding: 8px 0; border-top: 1px solid var(--border); }
.perm-dir:first-child { border-top: 0; }

/* 执行轨迹：时间轴与事件配色 */
.trace-timeline { position: relative; margin-top: 4px; }
.trace-timeline-track {
  position: relative; height: 48px; border-radius: var(--radius-sm);
  background: var(--bg-subtle); border: 1px solid var(--border);
  cursor: crosshair; user-select: none; -webkit-user-select: none; overflow: hidden;
}
.tl-span { position: absolute; height: 10px; border-radius: 2px; opacity: 0.9; cursor: pointer; }
.tl-span:hover { opacity: 1; }
.tl-span.tl-instant { width: 2px !important; border-radius: 1px; }
.tl-span.is-dim { opacity: 0.16; }
.tl-user { background: var(--tl-user); }
.tl-trigger { background: var(--tl-trigger); }
.tl-thinking { background: var(--tl-thinking); }
.tl-text { background: var(--tl-text); }
.tl-tool { background: var(--tl-tool); }
.tl-tool.is-failed { background: var(--tl-failed); }
.tl-compaction { background: var(--tl-compaction); }
.tl-lane-0 { top: 6px; }
.tl-lane-1 { top: 19px; }
.tl-lane-2 { top: 32px; }
.trace-window {
  position: absolute; top: 0; bottom: 0; pointer-events: none;
  background: var(--primary-soft);
  border-left: 1px solid var(--primary); border-right: 1px solid var(--primary);
}
@keyframes traceJumpPulse { 0% { background: var(--primary-soft); } 100% { background: transparent; } }
.trace-jump { animation: traceJumpPulse 1.8s ease-out; box-shadow: 0 0 0 2px var(--primary); border-radius: 6px; }
.trace-timeline-labels { display: flex; justify-content: space-between; margin-top: 6px; font-family: var(--mono); font-size: 11px; color: var(--text-faint); }
.trace-legend { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 10px; font-size: 12px; color: var(--text-muted); }
.trace-legend-dot { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; vertical-align: 1px; }
.trace-user-card { border-color: var(--border-strong); }
.trace-think { margin-top: 6px; border-left: 1px solid var(--border); padding: 2px 0 2px 10px; }
.trace-think > summary { cursor: pointer; color: var(--text-muted); font-size: 12px; font-weight: 600; }
.trace-think-body { margin-top: 4px; white-space: pre-wrap; word-break: break-word; color: var(--text-muted); font-size: 12.5px; max-height: 260px; overflow: auto; }
.trace-prompt { margin: 6px 0 2px; border-left: 1px solid var(--border); padding: 2px 0 2px 10px; }
.trace-prompt > summary { cursor: pointer; color: var(--text-muted); font-size: 12px; font-weight: 600; }
.trace-tool.is-failed { border-color: var(--danger); }
.trace-hidden { display: none !important; }

/* ---------- 指标格：细线分隔，不用卡片阴影 ---------- */
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 1px; background: var(--border); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.stat { background: var(--bg-elevated); padding: 14px 16px; min-width: 0; }
.stat-label { font-size: 12px; font-weight: 500; color: var(--text-muted); }
.stat-value { margin-top: 6px; font-size: 16px; font-weight: 600; color: var(--text); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.stat-value.mono { font-family: var(--mono); font-size: 13.5px; font-weight: 500; }
.stat-value.small { font-size: 13px; font-weight: 500; }
.stat-hint { margin-top: 4px; font-size: 11.5px; color: var(--text-faint); overflow-wrap: anywhere; }
.stat-wide { grid-column: span 2; }
@media (max-width: 560px) { .stat-wide { grid-column: auto; } }

.notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 16px;
  padding: 10px 14px;
  border-radius: var(--radius);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 13px;
}
.notice .icon { margin-top: 2px; color: var(--text-faint); }
.banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 16px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  font-size: 13px;
}
.banner .icon { margin-top: 2px; }
.banner .spacer { flex: 1; }
.banner-title { font-weight: 600; }
.banner.warn { background: var(--warning-soft); border-color: var(--warning-soft); color: var(--warning); }
.banner.danger { background: var(--danger-soft); border-color: var(--danger-soft); color: var(--danger); }

/* ---------- 徽标：无边框浅底，文字本身带状态色，不靠颜色单独表意 ---------- */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
}
.badge:empty { display: none; }
.badge.ok { background: var(--success-soft); color: var(--success); }
.badge.warn { background: var(--warning-soft); color: var(--warning); }
.badge.danger { background: var(--danger-soft); color: var(--danger); }
.badge.info { background: var(--primary-soft); color: var(--primary); }
.badge.muted { background: var(--bg-subtle); color: var(--text-muted); }

/* ---------- 按钮 ---------- */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 0.15s, color 0.15s, border-color 0.15s, opacity 0.15s;
}
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.primary { background: var(--primary); color: var(--on-primary); }
.btn.primary:hover:not(:disabled) { background: var(--primary-hover); }
.btn.secondary { background: var(--bg-elevated); border-color: var(--border-strong); color: var(--text); }
.btn.secondary:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--text-faint); }
.btn.danger { background: var(--danger); color: var(--on-primary); }
.btn.danger:hover:not(:disabled) { background: var(--danger-hover); }
.btn.ghost { color: var(--text-muted); }
.btn.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
.btn.small { height: 28px; padding: 0 10px; font-size: 12px; }

/* ---------- 表格：细线行，无斑马纹 ---------- */
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-elevated); }
table.data { width: 100%; border-collapse: collapse; font-size: 13px; min-width: 680px; }
table.data th {
  text-align: left;
  padding: 9px 14px;
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 500;
  background: var(--bg-elevated);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
table.data td { padding: 10px 14px; border-bottom: 1px solid var(--border); vertical-align: middle; }
table.data tbody tr:hover { background: var(--bg-hover); }
table.data tbody tr:last-child td { border-bottom: 0; }
.cell-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.cell-strong { font-weight: 600; }
.cell-mono { font-family: var(--mono); font-size: 12px; font-variant-numeric: tabular-nums; }
.empty, .loading { padding: 28px 16px; text-align: center; color: var(--text-faint); font-size: 13px; }
.hint-line { margin-top: 8px; font-family: var(--mono); font-size: 11.5px; color: var(--text-faint); }

/* ---------- 表单 ---------- */
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 16px; }
.radio-row { display: flex; flex-wrap: wrap; gap: 10px 22px; padding-top: 4px; }
.radio { display: inline-flex; align-items: center; gap: 7px; font-size: 13.5px; color: var(--text); cursor: pointer; }
.radio input { accent-color: var(--primary); width: 15px; height: 15px; }
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.field.full { grid-column: 1 / -1; }
.field label { font-size: 12px; font-weight: 600; color: var(--text-muted); }
.field .hint { font-size: 11.5px; color: var(--text-faint); }
input[type="text"], input[type="password"], input[type="url"], input[type="number"], select, textarea {
  width: 100%;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  padding: 7px 10px;
  font-size: 13px;
  color: var(--text);
  min-height: 34px;
  transition: border-color 0.15s, box-shadow 0.15s;
}
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--primary); box-shadow: 0 0 0 3px var(--primary-soft); }
textarea { min-height: 96px; resize: vertical; line-height: 1.55; }
textarea.mono, input.mono, select.mono { font-family: var(--mono); font-size: 12.5px; }
.check { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; color: var(--text); cursor: pointer; }
.label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.btn-row { display: flex; align-items: center; gap: 8px; }
.model-rows { display: flex; flex-direction: column; gap: 8px; }
.model-row { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) auto; align-items: center; gap: 8px; }
.model-row input[type="text"] { height: 32px; min-height: 32px; }
.model-spec { font-size: 12px; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty-row { padding: 14px; border: 1px dashed var(--border-strong); border-radius: var(--radius-sm); color: var(--text-faint); font-size: 12.5px; text-align: center; }
.modal-backdrop { position: fixed; inset: 0; background: rgba(12, 14, 18, 0.5); display: flex; align-items: center; justify-content: center; padding: 18px; z-index: 80; }
.modal-backdrop[hidden] { display: none; }
.modal { width: min(680px, 100%); max-height: 84vh; display: flex; flex-direction: column; background: var(--bg-elevated); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow-lg); }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--border); }
.modal-title { font-size: 14px; font-weight: 600; }
.modal-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; min-height: 0; overflow-y: auto; }
.modal-foot { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--border); }
.modal-foot .muted { flex: 1; }
.picker-list { display: flex; flex-direction: column; gap: 4px; overflow-y: auto; min-height: 140px; max-height: 46vh; }
.wechat-qr { display: flex; align-items: center; justify-content: center; min-height: 232px; background: #ffffff; border: 1px solid var(--border); border-radius: var(--radius-sm); }
.wechat-qr img { width: 220px; height: 220px; image-rendering: pixelated; }
.picker-row { display: grid; grid-template-columns: auto minmax(0, 1.5fr) minmax(0, 1fr); align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); cursor: pointer; font-weight: 400; }
.picker-row:hover { background: var(--bg-hover); }
.picker-row.selected { border-color: var(--primary); background: var(--primary-soft); }
.picker-row input[type="checkbox"] { width: 16px; height: 16px; min-height: 0; accent-color: var(--primary); }
.picker-id { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-spec { font-size: 12px; color: var(--text-faint); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.check input { width: 16px; height: 16px; min-height: 0; accent-color: var(--primary); flex: 0 0 auto; }
.check-inline { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-muted); cursor: pointer; white-space: nowrap; }
.check-inline input { width: 15px; height: 15px; accent-color: var(--primary); }
.form-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 16px; }
@media (max-width: 720px) { .form-grid { grid-template-columns: 1fr; } }

/* ---------- 详情键值 ---------- */
.kv-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 0 24px; }
.kv { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
.kv-key { color: var(--text-muted); flex: 0 0 auto; }
.kv-val { text-align: right; overflow-wrap: anywhere; font-weight: 500; min-width: 0; }

/* ---------- 网关计划卡片 ---------- */
.planned-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin-top: 16px; }
.planned { border: 1px dashed var(--border-strong); border-radius: var(--radius); padding: 14px 16px; background: transparent; }
.planned h3 { font-size: 13px; font-weight: 600; color: var(--text-muted); }
.planned p { font-size: 12px; color: var(--text-faint); margin-top: 4px; }
.danger-zone { border-style: dashed; border-color: var(--border-strong); }

/* ---------- 代码预览 ---------- */
pre.code {
  margin: 0;
  padding: 14px 16px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.6;
  max-height: 440px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

/* ---------- 登录 ---------- */
.login-wrap {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(12, 14, 18, 0.5);
}
.login-card {
  width: 100%;
  max-width: 360px;
  padding: 24px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow-lg);
}
.login-icon { color: var(--text-muted); }
.login-card h2 { font-size: 16px; font-weight: 600; margin: 12px 0 4px; }
.login-card p { font-size: 12.5px; color: var(--text-muted); margin-bottom: 16px; }
.login-card .btn { width: 100%; margin-top: 12px; }

/* ---------- Toast ---------- */
.toasts {
  position: fixed;
  top: calc(var(--topbar-h) + 12px);
  right: 16px;
  z-index: 80;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}
.toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 13px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-lg);
  font-size: 13px;
  color: var(--text);
  overflow-wrap: anywhere;
  animation: toastIn 0.18s ease-out;
}
.toast::before { content: ""; flex: 0 0 auto; width: 6px; height: 6px; margin-top: 7px; border-radius: 50%; background: var(--primary); }
.toast.ok::before { background: var(--success); }
.toast.err::before { background: var(--danger); }
.toast.out { opacity: 0; transform: translateX(8px); transition: opacity 0.2s, transform 0.2s; }
@keyframes toastIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.spin { display: inline-flex; animation: spin 0.7s linear infinite; }
#refreshGlyph { display: inline-flex; }
@keyframes spin { to { transform: rotate(360deg); } }

/* ---------- 液态玻璃（原型） ---------- */
/*
 * 近似 Apple Liquid Glass：半透明底 + backdrop blur + 镜面高光 + 边缘渐变。
 * 只给顶栏、侧栏、卡片、弹窗和登录卡；表格行与列表项不加，避免合成开销。
 */
:root {
  --glass-blur: 22px;
  --glass-sat: 180%;
  --glass-bg-chrome: linear-gradient(180deg, rgba(255,255,255,.62), rgba(255,255,255,.36));
  --glass-bg-card: linear-gradient(135deg, rgba(255,255,255,.52), rgba(255,255,255,.22));
  --glass-bg-strong: linear-gradient(135deg, rgba(255,255,255,.88), rgba(255,255,255,.70));
  --glass-border: rgba(255,255,255,.60);
  --glass-highlight: rgba(255,255,255,.86);
  --glass-highlight-opacity: .62;
  --glass-shadow: 0 18px 44px rgba(28,28,27,.10), inset 0 1px 0 rgba(255,255,255,.80), inset 0 -1px 0 rgba(0,0,0,.04);
  --mesh-1: rgba(42,92,74,.16);
  --mesh-2: rgba(84,116,176,.12);
  --mesh-3: rgba(178,140,92,.10);
}
[data-theme="dark"] {
  --glass-bg-chrome: linear-gradient(180deg, rgba(38,41,39,.62), rgba(24,27,25,.42));
  --glass-bg-card: linear-gradient(135deg, rgba(40,44,42,.48), rgba(24,27,26,.28));
  --glass-bg-strong: linear-gradient(135deg, rgba(36,39,37,.90), rgba(24,27,25,.76));
  --glass-border: rgba(255,255,255,.16);
  --glass-highlight: rgba(255,255,255,.24);
  --glass-highlight-opacity: .48;
  --glass-shadow: 0 20px 52px rgba(0,0,0,.48), inset 0 1px 0 rgba(255,255,255,.14), inset 0 -1px 0 rgba(0,0,0,.34);
  --mesh-1: rgba(116,181,152,.14);
  --mesh-2: rgba(107,159,208,.12);
  --mesh-3: rgba(210,166,82,.10);
}
body {
  background-color: var(--bg);
  background-image:
    radial-gradient(55% 45% at 12% 8%, var(--mesh-1), transparent 70%),
    radial-gradient(50% 55% at 88% 12%, var(--mesh-2), transparent 70%),
    radial-gradient(45% 50% at 50% 95%, var(--mesh-3), transparent 70%),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='72' height='72'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.12'/%3E%3C/svg%3E");
  background-attachment: fixed;
  background-size: auto, auto, auto, 72px 72px;
}
.topbar, .sidebar, .modal, .login-card, .card {
  background: var(--glass-bg-card);
  box-shadow: var(--glass-shadow);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
}
.topbar, .sidebar {
  background: var(--glass-bg-chrome);
  border-color: var(--glass-border);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  backdrop-filter: blur(24px) saturate(190%);
}
.modal, .login-card { background: var(--glass-bg-strong); border-color: transparent; }
.card { border-color: transparent; }
.card, .modal, .login-card { position: relative; }
.topbar::before, .modal::before, .login-card::before, .card::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background:
    radial-gradient(130% 90% at var(--mx, 30%) var(--my, -10%), var(--glass-highlight), transparent 58%),
    linear-gradient(180deg, rgba(255,255,255,.16), transparent 42%);
  opacity: var(--glass-highlight-opacity);
  pointer-events: none;
  mix-blend-mode: screen;
}
.modal::after, .login-card::after, .card::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  padding: 1px;
  background: linear-gradient(135deg, rgba(255,255,255,.85), rgba(255,255,255,.08) 36%, rgba(0,0,0,.06) 68%, rgba(255,255,255,.48));
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  opacity: .65;
  pointer-events: none;
}
[data-theme="dark"] .modal::after,
[data-theme="dark"] .login-card::after,
[data-theme="dark"] .card::after {
  background: linear-gradient(135deg, rgba(255,255,255,.26), rgba(255,255,255,.04) 36%, rgba(0,0,0,.30) 68%, rgba(255,255,255,.12));
  opacity: .55;
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .topbar, .sidebar, .modal, .login-card, .card { background: var(--bg-elevated); }
  .topbar::before, .modal::before, .login-card::before, .card::before,
  .modal::after, .login-card::after, .card::after { display: none; }
}
@media (prefers-reduced-transparency: reduce) {
  .topbar, .sidebar, .modal, .login-card, .card {
    background: var(--bg-elevated);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
  .topbar::before, .modal::before, .login-card::before, .card::before,
  .modal::after, .login-card::after, .card::after { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .topbar::before, .modal::before, .login-card::before, .card::before { display: none; }
}

/* ---------- 移动端 ---------- */
@media (max-width: 880px) {
  .nav-toggle { display: inline-grid; }
  .brand-ver { display: none; }
  .sidebar {
    position: fixed;
    left: 0;
    top: var(--topbar-h);
    bottom: 0;
    height: auto;
    z-index: 35;
    transform: translateX(-102%);
    transition: transform 0.2s ease;
    box-shadow: var(--shadow-lg);
  }
  .sidebar.open { transform: translateX(0); }
  .scrim {
    display: block;
    position: fixed;
    left: 0;
    right: 0;
    top: var(--topbar-h);
    bottom: 0;
    z-index: 34;
    background: rgba(12, 14, 18, 0.45);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s;
  }
  .scrim.open { opacity: 1; pointer-events: auto; }
  .main { padding: 18px 16px 56px; }
  .conn-text { display: none; }
  .topbar { padding: 0 12px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <button type="button" class="icon-btn nav-toggle" id="navToggle" aria-label="展开或收起导航" aria-expanded="false"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
      <span class="brand-mark" aria-hidden="true">S</span>
      <span class="brand-name">Steve 管理后台</span>
      <span class="brand-ver" id="brandVersion" title="当前服务版本">v—</span>
    </div>
    <div class="topbar-actions">
      <span class="conn" id="connStatus" data-state="idle"><span class="conn-dot" aria-hidden="true"></span><span class="conn-text" id="connText">连接中…</span></span>
      <button type="button" class="icon-btn" id="themeToggle" title="切换主题" aria-label="切换主题"></button>
      <button type="button" class="icon-btn" id="refreshBtn" title="刷新当前页面" aria-label="刷新当前页面"><span id="refreshGlyph"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4v5h-5M4 20v-5h5M4.6 9a8 8 0 0 1 13.2-3L20 9M4 15l2.2 3a8 8 0 0 0 13.2-3"/></svg></span></button>
    </div>
  </header>

  <div class="error-bar" id="errorBar" hidden role="alert">
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
    <span class="msg" id="errorText"></span>
    <button type="button" id="errorClose" aria-label="关闭错误提示"><svg class="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
  </div>

  <div class="shell">
    <aside class="sidebar" id="sidebar" aria-label="主导航">
      <div class="nav-group-label">管理</div>
      <nav class="nav">
        <a class="nav-item" href="#overview" data-view="overview"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 5h16v14H4zM4 10h16M10 10v9"/></svg></span><span>概览</span></a>
        <a class="nav-item" href="#providers" data-view="providers"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M12 4 5 8v8l7 4 7-4V8l-7-4ZM5 8l7 4 7-4M12 12v8"/></svg></span><span>模型供应商</span></a>
        <a class="nav-item" href="#gateways" data-view="gateways"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 18V9a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v9M4 14h16M8 14v4M16 14v4M4 18h16"/></svg></span><span>网关</span></a>
        <a class="nav-item" href="#search" data-view="search"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l5 5"/></svg></span><span>联网搜索</span></a>
        <a class="nav-item" href="#permissions" data-view="permissions"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6l-7-3ZM9.5 12l2 2 3.5-4"/></svg></span><span>权限与审批</span></a>
        <a class="nav-item" href="#mcp" data-view="mcp"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M9 4v5M15 4v5M6 9h12v4a6 6 0 0 1-6 6v3M9 12h6"/></svg></span><span>MCP 服务</span></a>
        <a class="nav-item" href="#skills" data-view="skills"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M12 4 4 8l8 4 8-4-8-4ZM4 12l8 4 8-4M4 16l8 4 8-4"/></svg></span><span>技能</span></a>
        <a class="nav-item" href="#memory" data-view="memory"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M6 4h12v16l-6-4-6 4V4ZM9 9h6M9 12.5h6"/></svg></span><span>记忆</span></a>
        <a class="nav-item" href="#extensions" data-view="extensions"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 5h7v7H4zM13 5h7v7h-7zM4 13h7v6H4zM13 13h7v6h-7z"/></svg></span><span>扩展</span></a>
        <a class="nav-item" href="#sessions" data-view="sessions"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg></span><span>会话</span></a>
        <a class="nav-item" href="#traces" data-view="traces"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 6h10M4 12h16M4 18h7M18 4v4M10 16v4"/></svg></span><span>执行轨迹</span></a>
        <a class="nav-item" href="#schedules" data-view="schedules"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8v4l3 2"/></svg></span><span>定时任务</span></a>
        <a class="nav-item" href="#system" data-view="system"><span class="nav-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="M4 6h16v12H4zM4 10h16M7 14h4M7 16.5h8"/></svg></span><span>系统</span></a>
      </nav>
      <div class="nav-foot">Steve 管理后台<br>本地运维控制面 · Token 保护</div>
    </aside>
    <div class="scrim" id="scrim"></div>
    <main class="main" id="main">
      <div class="banner warn" id="restartBanner" hidden>
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
        <span>配置已修改，需重启服务生效。</span>
        <span class="spacer"></span>
        <button type="button" class="btn secondary small" id="restartBannerBtn">立即重启</button>
      </div>
      <div class="banner warn" id="modelBanner" hidden>
        <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
        <span id="modelBannerText">还没有可用的模型：服务已经在运行，但发消息会失败。到「模型供应商」里添加并激活一个，下一条消息就会生效，不需要重启。</span>
        <span class="spacer"></span>
        <button type="button" class="btn primary small" id="modelBannerBtn">去配置</button>
        <p class="muted small" id="modelBannerNote" hidden></p>
      </div>

      <!-- 概览 -->
      <section class="view" id="view-overview">
        <div class="page-head">
          <div>
            <h1 class="page-title">概览</h1>
            <p class="page-desc">服务运行状态与关键配置一览，每 5 秒自动刷新。</p>
          </div>
        </div>
        <div class="card-grid" id="overviewGrid">
          <div class="stat"><div class="stat-label">加载中</div><div class="stat-value small">正在读取 overview…</div></div>
        </div>
        <div class="notice">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v.01M12 12v7"/></svg>
          <span>最近事件流：前往 <a href="/streams" target="_blank" rel="noopener">/streams</a> 查看（JSON）。</span>
        </div>
      </section>

      <!-- 权限与审批 -->
      <section class="view" id="view-permissions" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">权限与审批</h1>
            <p class="page-desc">决定史蒂夫能碰什么：只读、只在工作区里改，还是完全放开。改完立刻生效，不用重启。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="permReloadBtn">刷新</button>
          </div>
        </div>

        <div class="banner" id="pendingBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8v5M12 16h.01"/></svg>
          <span>有 <b id="pendingCount">0</b> 个操作在等你确认，超过 10 分钟会自动拒绝。</span>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">当前等待确认的申请</div>
                <div class="card-sub">在飞书或微信里回复 1 / 2 / 3 也会落到这里，两边是同一个审批。</div>
              </div>
              <span id="pendingBadge" class="badge muted">0</span>
            </div>
            <div id="approvalList"><div class="empty">没有等待确认的申请。</div></div>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">权限等级</div>
                <div class="card-sub">这是给人看的三档，不是沙箱：它靠拒绝工具调用来实现，所以改的是「史蒂夫能做什么」。</div>
              </div>
              <span id="permLevelBadge" class="badge muted">加载中</span>
            </div>
            <form id="permForm" novalidate>
              <div class="stack" id="permLevels"></div>
              <div class="field mt">
                <div class="label-row">
                  <label for="permDirInput">可操作目录</label>
                  <span class="hint">工作区内的读写直接放行；多个目录用每行一个的方式添加。</span>
                </div>
                <div class="row">
                  <input id="permDirInput" type="text" class="mono" placeholder="/path/to/project 或 ~/notes" autocomplete="off">
                  <button type="button" class="btn secondary" id="permDirAddBtn">添加目录</button>
                </div>
                <div id="permDirs" class="mt"></div>
                <span class="hint" id="permRootsHint"></span>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="permSaveBtn">保存权限设置</button>
              </div>
            </form>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">任何等级都会拒绝的命令</div>
                <div class="card-sub">「完全权限」保留的最后一道闸：能改文件，不能把机器搞没。命中这些就拒绝，不弹申请。</div>
              </div>
            </div>
            <ul class="plain-list" id="permBlocked"></ul>
          </div>
        </div>
      </section>

      <!-- MCP 服务 -->
      <section class="view" id="view-mcp" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">MCP 服务</h1>
            <p class="page-desc">给史蒂夫接外部工具的地方。保存后立刻生效，不用重启——下一条消息就能用上新工具。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="mcpReloadBtn">刷新</button>
          </div>
        </div>

        <div class="banner warn" id="mcpProblemBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
          <span>文件里有读不了的条目：<span id="mcpProblems" class="mono small"></span></span>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">已配置的 MCP 服务</div>
                <div class="card-sub">存在 <span class="mono" id="mcpFile">~/.steve/mcp.json</span>，改这个文件和控制台是同一件事。</div>
              </div>
              <span id="mcpBadge" class="badge muted">加载中</span>
            </div>
            <div id="mcpList"><div class="empty">还没有配置 MCP 服务。</div></div>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">添加 / 修改</div>
                <div class="card-sub">名字用来做工具前缀（<span class="mono">mcp__&lt;名字&gt;__&lt;工具&gt;</span>）；命令是要跑的可执行文件。</div>
              </div>
            </div>
            <form id="mcpForm" novalidate>
              <div class="field">
                <label for="mcpName">名字</label>
                <input id="mcpName" type="text" class="mono" placeholder="filesystem" autocomplete="off">
                <span class="hint">同一名字会被覆盖。</span>
              </div>
              <div class="field">
                <label for="mcpCommand">命令</label>
                <input id="mcpCommand" type="text" class="mono" placeholder="npx" autocomplete="off">
                <span class="hint">写 PATH 里能找到的程序；绝对路径也行。</span>
              </div>
              <div class="field">
                <label for="mcpArgs">参数</label>
                <input id="mcpArgs" type="text" class="mono" placeholder="-y @modelcontextprotocol/server-filesystem ~/notes" autocomplete="off">
                <span class="hint">空格分隔，需要带空格的值用双引号包起来，例如 <span class="mono">"/path/with space"</span>。</span>
              </div>
              <div class="field">
                <div class="label-row">
                  <label for="mcpEnv">环境变量</label>
                  <span class="hint">每行一个 <span class="mono">KEY=VALUE</span>，机会原样拿到。</span>
                </div>
                <textarea id="mcpEnv" class="mono" rows="3" placeholder="NOTES_DIR=/Users/you/notes"></textarea>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="mcpSaveBtn">保存并立即生效</button>
                <button type="button" class="btn ghost" id="mcpResetBtn">清空表单</button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- 模型供应商 -->
      <section class="view" id="view-providers" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">模型供应商</h1>
            <p class="page-desc">管理模型接入端点。保存、删除或切换激活供应商后，需要重启 Steve 服务才会生效。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn primary" id="providerNewBtn">＋ 新增供应商</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data">
            <thead>
              <tr>
                <th>名称</th>
                <th>Base URL</th>
                <th>默认模型</th>
                <th>可用模型</th>
                <th>思考</th>
                <th>图片</th>
                <th>请求头</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="providerRows">
              <tr><td colspan="8"><div class="loading">加载中…</div></td></tr>
            </tbody>
          </table>
        </div>
        <div class="hint-line" id="providerSummary">加载中…</div>

        <div class="card card-pad mt" id="providerFormCard" hidden>
          <form id="providerForm" novalidate>
            <div class="card-head">
              <div>
                <div class="card-title" id="providerFormTitle">新增供应商</div>
                <div class="card-sub">API Key 仅保存在服务端配置中，不会回显。</div>
              </div>
              <button type="button" class="btn ghost small" id="providerCancelBtn">取消</button>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="pv-name">名称</label>
                <input id="pv-name" type="text" placeholder="例如 openai" autocomplete="off">
              </div>
              <div class="field">
                <label for="pv-baseUrl">Base URL</label>
                <input id="pv-baseUrl" type="text" placeholder="https://api.openai.com/v1" autocomplete="off">
              </div>
              <div class="field">
                <label for="pv-apiKey">API Key</label>
                <input id="pv-apiKey" type="password" placeholder="输入 API Key（可留空）" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="pv-defaultModel">默认模型</label>
                <input id="pv-defaultModel" type="text" placeholder="例如 gpt-4.1" autocomplete="off">
              </div>
              <div class="field full">
                <div class="label-row">
                  <label>可用模型</label>
                  <div class="btn-row">
                    <button type="button" class="btn ghost small" id="pv-pickModels">选择模型</button>
                    <button type="button" class="btn ghost small" id="pv-addModel">手动添加</button>
                  </div>
                </div>
                <div class="model-rows" id="pv-modelRows"></div>
                <span class="hint" id="pv-modelsHint">「选择模型」从供应商的 /v1/models 拉取并按需勾选；也可以手动添加模型 ID。</span>
              </div>
              <div class="field full">
                <label class="check"><input type="checkbox" id="pv-reasoning"> 开启思考（reasoning）</label>
              </div>
              <div class="field full">
                <label class="check"><input type="checkbox" id="pv-images"> 支持图片（vision）</label>
                <span class="hint">默认开启：发给模型的图片才会被看见。只有确认这个模型是纯文本模型时才取消勾选。</span>
              </div>
              <div class="field full">
                <div class="label-row">
                  <label for="pv-headers">自定义请求头</label>
                  <span class="hint">每行一个 <span class="mono">名称: 值</span></span>
                </div>
                <textarea id="pv-headers" class="mono" rows="3" placeholder="x-opencode-session: $&#123;sessionId&#125;"></textarea>
                <span class="hint" id="pv-headersHint">值支持占位符 <span class="mono">$&#123;sessionId&#125;</span>：发送时自动替换为当前会话 ID。留空则不发该请求头。</span>
              </div>
              <div class="field full">
                <div class="label-row">
                  <label for="pv-hosts">生效域名</label>
                  <span class="hint">留空 = 仅 Base URL 的域名</span>
                </div>
                <input id="pv-hosts" type="text" placeholder="例如 opencode.ai（逗号分隔，可留空）" autocomplete="off">
                <span class="hint">请求头的 host 与这里或 Base URL 的 host 一致时才发送，所以改过 Base URL 的供应商不会误带别的供应商的请求头。</span>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn primary" id="providerSaveBtn">保存供应商</button>
              <span class="muted small">保存后需重启服务生效。</span>
            </div>
          </form>
        </div>
      </section>

      <!-- 网关 -->
      <section class="view" id="view-gateways" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">网关</h1>
            <p class="page-desc">把事件流接入聊天网关。飞书机器人默认使用<b>长连接</b>接收事件，不需要公网回调地址；也可以切换为 HTTP 回调（<span class="mono">/feishu/events</span>，需要公网可访问地址）。</p>
          </div>
        </div>
        <details class="card card-pad gw-card">
          <summary class="gw-summary">
            <div class="gw-summary-text">
              <div class="card-title">飞书机器人 <span id="feishuStatus"></span></div>
              <div class="card-sub">默认折叠，点开再改；保存后需重启服务生效，留空的字段表示保持不变。</div>
            </div>
            <span class="gw-chevron" aria-hidden="true"></span>
          </summary>
          <div class="gw-body">
          <div class="kv-list" id="feishuDetails">
            <div class="loading">加载中…</div>
          </div>
          <form id="gatewayForm" novalidate>
            <div class="form-grid mt">
              <div class="field full">
                <label>事件接收方式</label>
                <div class="radio-row">
                  <label class="radio"><input type="radio" name="gw-mode" value="ws" checked> 长连接（推荐，无需公网地址）</label>
                  <label class="radio"><input type="radio" name="gw-mode" value="http"> HTTP 回调（需公网地址与 Verification Token）</label>
                </div>
              </div>
              <div class="field">
                <label for="gw-appId">App ID</label>
                <input id="gw-appId" type="text" placeholder="留空保持不变" autocomplete="off">
              </div>
              <div class="field">
                <label for="gw-appSecret">App Secret</label>
                <input id="gw-appSecret" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="gw-verificationToken">Verification Token</label>
                <input id="gw-verificationToken" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="gw-encryptKey">Encrypt Key（可选）</label>
                <input id="gw-encryptKey" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field full">
                <label for="gw-apiBase">API Base（可选，默认 https://open.feishu.cn）</label>
                <input id="gw-apiBase" type="text" class="mono" placeholder="https://open.feishu.cn">
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn primary" id="gatewaySaveBtn">保存网关配置</button>
              <button type="button" class="btn secondary" id="gatewayClearBtn">清空该网关配置</button>
              <span class="muted small">保存后需重启服务生效。</span>
            </div>
          </form>
          </div>
        </details>
        <details class="card card-pad gw-card mt">
          <summary class="gw-summary">
            <div class="gw-summary-text">
              <div class="card-title">微信 ClawBot <span id="wechatStatus"></span></div>
              <div class="card-sub">默认折叠，点开再扫码；登录记录写在 <span class="mono" id="wechatFile">~/.steve/wechat.json</span>，保存后需重启服务生效。默认只有扫码的那个号能让它做事。</div>
            </div>
            <span class="gw-chevron" aria-hidden="true"></span>
          </summary>
          <div class="gw-body">
          <div class="kv-list" id="wechatDetails">
            <div class="loading">加载中…</div>
          </div>
          <div class="form-actions">
            <button type="button" class="btn primary" id="wechatLoginBtn">扫码登录</button>
            <button type="button" class="btn secondary" id="wechatLogoutBtn">退出登录</button>
            <span class="muted small" id="wechatHint">登录用的是 ClawBot 官方二维码；扫码后本机保存 token。</span>
          </div>
          </div>
        </details>
        <div class="planned-grid">
          <div class="planned">
            <h3>企业微信</h3>
            <p>规划中：企业微信机器人 / 应用消息接入。</p>
          </div>
          <div class="planned">
            <h3>QQ</h3>
            <p>规划中：QQ 机器人接入。</p>
          </div>
        </div>
      </section>

      <!-- 联网搜索 -->
      <section class="view" id="view-search" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">联网搜索</h1>
            <p class="page-desc">决定 <span class="mono">web_search</span> 用谁的数据。不配任何 key 也能搜（走 DuckDuckGo），配了 key 的会自动优先；保存后<b>下一个会话</b>即生效，无需重启。</p>
          </div>
        </div>
        <div class="card card-pad">
          <div class="card-head">
            <div>
              <div class="card-title">当前搜索源 <span id="searchActive"></span></div>
              <div class="card-sub" id="searchActiveNote"></div>
            </div>
          </div>
          <div class="kv-list" id="searchProviders">
            <div class="loading">加载中…</div>
          </div>
        </div>
        <div class="card card-pad mt">
          <div class="card-head">
            <div>
              <div class="card-title">API Key</div>
              <div class="card-sub">写入 <span class="mono">~/.steve/.env</span>；key 保存后不回显，留空表示保持不变。</div>
            </div>
          </div>
          <form id="searchForm" novalidate>
            <div class="form-grid">
              <div class="field">
                <label for="search-tavily">Tavily API Key（<a href="https://app.tavily.com" target="_blank" rel="noopener">获取</a>，每月 1000 次免费）</label>
                <input id="search-tavily" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="search-exa">Exa API Key（<a href="https://dashboard.exa.ai" target="_blank" rel="noopener">获取</a>）</label>
                <input id="search-exa" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="search-brave">Brave API Key（<a href="https://brave.com/search/api" target="_blank" rel="noopener">获取</a>，有免费额度）</label>
                <input id="search-brave" type="password" placeholder="留空保持不变" autocomplete="new-password">
              </div>
              <div class="field">
                <label for="search-provider">优先使用</label>
                <select id="search-provider">
                  <option value="">自动（有 key 用有 key 的）</option>
                  <option value="tavily">Tavily</option>
                  <option value="exa">Exa</option>
                  <option value="brave">Brave</option>
                  <option value="duckduckgo">DuckDuckGo（无 key）</option>
                  <option value="wikipedia">Wikipedia（无 key）</option>
                  <option value="none">关闭搜索</option>
                </select>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn primary" id="searchSaveBtn">保存</button>
              <span class="muted small">点名但不填 key 会关掉搜索，不会偷偷换成别家。</span>
            </div>
          </form>
        </div>
      </section>

      <!-- 技能 -->
      <section class="view" id="view-skills" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">技能</h1>
            <p class="page-desc">技能是一段写好的做事步骤。史蒂夫平时只知道每个技能叫什么、什么时候用；真到要用的时候才去读正文——所以装几十个也不占上下文。保存后立刻生效，不用重启。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="skillReloadBtn">刷新</button>
            <button type="button" class="btn primary small" id="skillNewBtn">新增技能</button>
          </div>
        </div>

        <div class="banner warn" id="skillProblemBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
          <span>有技能读不了：<span id="skillProblems" class="mono small"></span></span>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">已安装的技能</div>
                <div class="card-sub">存在 <span class="mono" id="skillDir">~/.steve/skills</span>，每个技能一个目录，里面有 <span class="mono">SKILL.md</span>。点一行看正文。</div>
              </div>
              <span id="skillBadge" class="badge muted">加载中</span>
            </div>
            <div id="skillList"><div class="empty">还没有技能。点右上角「新增技能」，或者直接把一个目录放进技能文件夹。</div></div>
          </div>

          <div class="card card-pad" id="skillDetailCard" hidden>
            <div class="card-head">
              <div>
                <div class="card-title" id="skillDetailName">技能正文</div>
                <div class="card-sub" id="skillDetailMeta"></div>
              </div>
              <div class="page-actions">
                <button type="button" class="btn ghost small" id="skillEditBtn">编辑</button>
                <button type="button" class="btn ghost small" id="skillDeleteBtn">删除</button>
              </div>
            </div>
            <pre class="mono small pre-block" id="skillDetailBody"></pre>
            <div id="skillDetailFiles" class="hint" hidden></div>
          </div>

          <div class="card card-pad" id="skillFormCard">
            <div class="card-head">
              <div>
                <div class="card-title" id="skillFormTitle">新增技能</div>
                <div class="card-sub">描述只写一句「什么时候该用它」：模型就是靠这一句决定要不要打开。正文写具体步骤。</div>
              </div>
            </div>
            <form id="skillForm" novalidate>
              <div class="field">
                <label for="skillName">名字</label>
                <input id="skillName" type="text" class="mono" placeholder="release-notes" autocomplete="off">
                <span class="hint">字母、数字、点、下划线、短横线；同时是文件夹名，改了就是另一个技能。</span>
              </div>
              <div class="field">
                <label for="skillDescription">什么时候用它</label>
                <input id="skillDescription" type="text" placeholder="把两个版本之间的提交整理成一段发布说明" autocomplete="off">
                <span class="hint">一句话，写清触发场景；不写就保存不了。</span>
              </div>
              <div class="field">
                <div class="label-row">
                  <label for="skillBody">正文</label>
                  <span class="hint">支持 Markdown。可以写「模板见 templates/x.md」，到时候模型会自己来读。</span>
                </div>
                <textarea id="skillBody" class="mono" rows="10" placeholder="1. 跑 git log --oneline 上个版本..HEAD 拿到提交 2. 按 feat / fix / chore 分类 3. 每条写一句人话"></textarea>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="skillSaveBtn">保存并立即生效</button>
                <button type="button" class="btn ghost" id="skillResetBtn">清空</button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- 记忆 -->
      <section class="view" id="view-memory" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">记忆</h1>
            <p class="page-desc">长期记忆是史蒂夫跨对话保留的事实和偏好。它存在 <span class="mono">~/.steve/memory</span>：模型用 remember / recall / forget 读写，聊天里也能用 <span class="mono">/memory</span>。保存后下一条消息就生效，不用重启。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="memoryReloadBtn">刷新</button>
            <button type="button" class="btn primary small" id="memoryNewBtn">新增记忆</button>
          </div>
        </div>

        <div class="banner warn" id="memoryProblemBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
          <span>有记忆文件读不了：<span id="memoryProblems" class="mono small"></span></span>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">用户画像</div>
                <div class="card-sub">存在 <span class="mono" id="memoryProfileFile">~/.steve/memory/profile.md</span>，每次对话都会带上。写稳定的偏好和背景，不要写密码或密钥。</div>
              </div>
              <span id="memoryBadge" class="badge muted">加载中</span>
            </div>
            <div class="field">
              <textarea id="memoryProfile" class="mono" rows="6" placeholder="例如：我在杭州，做后端；回答尽量简短，先给结论。"></textarea>
            </div>
            <div class="form-actions">
              <button type="button" class="btn primary" id="memoryProfileSave">保存画像</button>
              <span class="hint">保存后下一条消息生效；清空并保存就是删除画像。</span>
            </div>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">记住的事</div>
                <div class="card-sub">模型用 <span class="mono">remember</span> 写入；相关的事会自动出现在对话里，「长期」的每次都会带上。</div>
              </div>
            </div>
            <div id="memoryList"><div class="empty">还没有记住任何事。点右上角「新增记忆」，或者在聊天里直接说「记住……」。</div></div>
          </div>

          <div class="card card-pad" id="memoryFormCard">
            <div class="card-head">
              <div>
                <div class="card-title" id="memoryFormTitle">新增记忆</div>
                <div class="card-sub">一次写一件事，用能独立看懂的话。标签可选，用来分类和检索。</div>
              </div>
            </div>
            <form id="memoryForm" novalidate>
              <div class="field">
                <label for="memoryText">内容</label>
                <textarea id="memoryText" class="mono" rows="4" placeholder="例如：用户喜欢喝美式咖啡，不加糖。"></textarea>
              </div>
              <div class="field">
                <label for="memoryTags">标签</label>
                <input id="memoryTags" type="text" class="mono" placeholder="preference, food" autocomplete="off">
                <span class="hint">逗号分隔；可以留空。</span>
              </div>
              <div class="field">
                <label class="check"><input type="checkbox" id="memoryPinned"> 长期记住（每次对话都带上）</label>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="memorySaveBtn">保存并立即生效</button>
                <button type="button" class="btn ghost" id="memoryResetBtn">清空</button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- 扩展 -->
      <section class="view" id="view-extensions" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">扩展</h1>
            <p class="page-desc">扩展是被史蒂夫加载进会话的代码：它们能注册工具、注册命令，也能在工具执行前后插一手。这里能看到已经配置的扩展、导入新的扩展，或者临时停用某个。导入或启停后立即重载，不用重启。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="piReloadBtn">刷新</button>
            <button type="button" class="btn primary small" id="piImportFocusBtn">导入扩展</button>
          </div>
        </div>

        <div class="banner warn" id="piProblemBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
          <span>有扩展加载失败：<span id="piProblems" class="mono small"></span></span>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">已配置的扩展</div>
                <div class="card-sub">
                  管理目录 <span class="mono" id="piDir">~/.steve/pi-extensions</span>；另外会加载 <span class="mono">STEVE_PI_EXTENSIONS</span> 指向的路径，以及 <span class="mono">~/.pi/agent/extensions</span>（只展示，可以一键导入管理目录）。
                </div>
              </div>
              <span id="piBadge" class="badge muted">加载中</span>
            </div>
            <div id="piList"><div class="empty">还没有扩展。把 .mjs / .js / .ts / .mts 文件放进管理目录，或者点右上角「导入扩展」粘贴源码。</div></div>
          </div>

          <div class="card card-pad" id="piDetailCard" hidden>
            <div class="card-head">
              <div>
                <div class="card-title" id="piDetailName">扩展源码</div>
                <div class="card-sub mono small" id="piDetailMeta"></div>
              </div>
              <div class="page-actions">
                <button type="button" class="btn ghost small" id="piDetailAdoptBtn" hidden>导入并管理</button>
                <button type="button" class="btn ghost small" id="piDetailToggleBtn">停用</button>
                <button type="button" class="btn ghost small" id="piDetailDeleteBtn">删除</button>
              </div>
            </div>
            <div class="hint" id="piDetailSummary">加载中</div>
            <pre class="mono small pre-block" id="piDetailBody"></pre>
          </div>

          <div class="card card-pad" id="piInstallCard">
            <div class="card-head">
              <div>
                <div class="card-title">从 npm 安装</div>
                <div class="card-sub">安装声明了 <span class="mono">pi.extensions</span> 的包（例如 <span class="mono">pi-computer-use</span>），装进管理目录的 <span class="mono">node_modules</span>，装完立即加载；卸载时连包目录一起删。需要联网，npm 慢的时候要等几十秒。</div>
              </div>
            </div>
            <form id="piInstallForm" novalidate>
              <div class="field">
                <label for="piSpec">包名</label>
                <input id="piSpec" type="text" class="mono" placeholder="pi-computer-use 或 pkg@1.2.3" autocomplete="off">
                <span class="hint">只接受 npm 仓库里的名字；<span class="mono">git:</span>、<span class="mono">file:</span> 和 URL 安装不开放。包里的 typebox / pi-ai 会用史蒂夫自己的版本顶替。</span>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="piInstallBtn">安装并加载</button>
              </div>
            </form>
          </div>

          <div class="card card-pad" id="piImportCard">
            <div class="card-head">
              <div>
                <div class="card-title">导入扩展</div>
                <div class="card-sub">源码写进管理目录，导入后立即加载。只认 .mjs / .js / .ts / .mts，必须 export default 一个函数；写法和 pi 扩展一致。</div>
              </div>
            </div>
            <form id="piImportForm" novalidate>
              <div class="field">
                <label for="piFileName">文件名</label>
                <input id="piFileName" type="text" class="mono" placeholder="my-extension.mjs" autocomplete="off">
                <span class="hint">带后缀，字母、数字、点、下划线、短横线；同名会覆盖已导入的版本。</span>
              </div>
              <div class="field">
                <div class="label-row">
                  <label for="piFileSource">源码</label>
                  <span class="hint">export default function (pi) { pi.registerTool(...) }</span>
                </div>
                <textarea id="piFileSource" class="mono" rows="12" placeholder="export default function (pi) {
  pi.registerTool({
    name: &quot;say_hi&quot;,
    description: &quot;打个招呼&quot;,
    parameters: pi.Type.Object({}),
    execute: async () => ({ content: [{ type: &quot;text&quot;, text: &quot;hi&quot; }] }),
  });
}"></textarea>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="piImportBtn">导入并加载</button>
                <button type="button" class="btn ghost" id="piImportResetBtn">清空</button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- 会话 -->
      <section class="view" id="view-sessions" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">会话</h1>
            <p class="page-desc">聊天地址（飞书私聊、群、微信）先绑定到一段会话，消息才知道进哪条流。聊天里发 /new 会新开一段并保留旧会话，发 /sessions 看最近的、/resume 切回。把两个渠道绑到同一条流，它们就是同一个会话，共享同一段上下文；改完立即生效。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="sessionReloadBtn">刷新</button>
          </div>
        </div>

        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">当前绑定</div>
                <div class="card-sub">
                  文件 <span class="mono" id="sessionFile">~/.steve/bindings.json</span>。没有绑定的聊天会按旧规则落到它自己的哈希流，并在第一条消息时自动写到这里。
                </div>
              </div>
              <span id="sessionBadge" class="badge muted">加载中</span>
            </div>
            <div id="sessionList"><div class="empty">还没有绑定。聊天发来第一条消息时会自动绑定；也可以在下面手动加。</div></div>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">改绑</div>
                <div class="card-sub">把已有聊天换到另一条流；旧流不会被删除，随时可以换回来。</div>
              </div>
            </div>
            <form id="sessionRebindForm" novalidate>
              <div class="row">
                <div class="field">
                  <label for="sessionSurface">聊天</label>
                  <select id="sessionSurface" class="mono" aria-label="选择要改绑的聊天"></select>
                </div>
                <div class="field">
                  <label for="sessionTarget">目标会话</label>
                  <select id="sessionTarget" class="mono" aria-label="选择目标会话"></select>
                </div>
              </div>
              <div class="field">
                <label for="sessionStream">或直接填 stream id</label>
                <input id="sessionStream" type="text" class="mono" placeholder="留空则用上面的选择；更早的会话可以在这里粘 id" autocomplete="off">
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="sessionBindBtn">保存绑定</button>
                <button type="button" class="btn ghost" id="sessionUnbindBtn">解除绑定</button>
              </div>
            </form>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">新增聊天 / 新开会话</div>
                <div class="card-sub">给还没出现过的聊天预先绑定，或者以所选流为起点新开一段再接到这个聊天。两个聊天绑到同一条流时，它们共享上下文。</div>
              </div>
            </div>
            <form id="sessionNewForm" novalidate>
              <div class="row">
                <div class="field">
                  <label for="sessionChannel">渠道</label>
                  <select id="sessionChannel">
                    <option value="feishu">飞书</option>
                    <option value="wechat">微信</option>
                  </select>
                </div>
                <div class="field">
                  <label for="sessionKey">聊天 ID</label>
                  <input id="sessionKey" type="text" class="mono" placeholder="oc_xxx 或 wxid_xxx" autocomplete="off">
                </div>
              </div>
              <div class="field">
                <label for="sessionTitle">新会话标题（可选）</label>
                <input id="sessionTitle" type="text" placeholder="例如：工作、旅行计划" autocomplete="off">
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="sessionNewBtn">新建会话并绑定</button>
                <button type="button" class="btn ghost" id="sessionBindExistingBtn">绑定到所选会话</button>
              </div>
              <span class="hint">「绑定到所选会话」用的是上面「目标会话」里选中的那一条，不会新建流。</span>
            </form>
          </div>
        </div>
      </section>

      <!-- 执行轨迹 -->
      <section class="view" id="view-traces" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">执行轨迹</h1>
            <p class="page-desc">一条请求从进来到结束，中间跑了哪几轮、调了哪些工具、吃了什么参数、拿到什么结果。数据来自会话日志本身，没有额外开销；默认隐藏参数里的密钥，勾选「显示原文」才展开。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn secondary small" id="traceReloadBtn">刷新</button>
          </div>
        </div>

        <div class="card card-pad">
          <div class="field">
            <div class="label-row">
              <label for="traceStream">会话</label>
              <span class="hint">手输 streamId，或者按渠道挑一个——微信／飞书里绑定过的会话会按时间倒序留在这里，换过的会话也不会丢。</span>
            </div>
            <div class="row">
              <input id="traceStream" type="text" class="mono" placeholder="streamId，例如 43c4a80fe910" autocomplete="off">
              <select id="traceChannel" class="mono">
                <option value="">从对话打开…</option>
              </select>
              <button type="button" class="btn primary small" id="traceOpenBtn">查看</button>
            </div>
          </div>
          <div class="row" id="traceRevealRow">
            <label class="check"><input type="checkbox" id="traceReveal"> 显示原文（不脱敏）</label>
            <span class="hint" id="traceMaskNote"></span>
          </div>
        </div>

        <div class="banner danger" id="traceErrorBanner" hidden>
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg>
          <span id="traceError"></span>
        </div>

        <div class="stack" id="traceResult" hidden>
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title" id="traceTitle">轨迹</div>
                <div class="card-sub" id="traceSummary"></div>
              </div>
              <span class="badge muted" id="traceBadge"></span>
            </div>
          </div>
          <div class="card card-pad" id="traceTimelineCard" hidden>
            <div class="card-head">
              <div>
                <div class="card-title">时间轴</div>
                <div class="card-sub">颜色区分事件：用户在轨道上方的标记，思考与回复在中轨，工具与压缩在下轨。在轨道上按住拖动框选一段时间：时间轴会缩放到这段、只画这段里的事件，下面也只保留这段；点色块跳到对应事件并高亮（保持当前缩放），双击空白回到全景。</div>
              </div>
              <div class="row" id="traceWindowTools" hidden>
                <span class="badge" id="traceWindowLabel"></span>
                <button type="button" class="btn secondary small" id="traceWindowClear">清除筛选</button>
              </div>
            </div>
            <div class="trace-timeline">
              <div class="trace-timeline-track" id="traceTimelineTrack"></div>
              <div class="trace-timeline-labels" id="traceTimelineLabels"></div>
            </div>
            <div class="trace-legend">
              <span><span class="trace-legend-dot tl-user"></span>用户</span>
              <span><span class="trace-legend-dot tl-thinking"></span>思考</span>
              <span><span class="trace-legend-dot tl-text"></span>回复</span>
              <span><span class="trace-legend-dot tl-tool"></span>工具</span>
              <span><span class="trace-legend-dot tl-compaction"></span>压缩</span>
              <span><span class="trace-legend-dot tl-trigger"></span>触发器</span>
            </div>
          </div>
          <div id="traceBody"></div>
        </div>

        <div class="card card-pad" id="traceEmpty">
          <div class="empty">还没有打开任何会话。手输一个 streamId，或者从上面的下拉框里挑一个最近的对话。</div>
        </div>
      </section>

      <!-- 定时任务 -->
      <section class="view" id="view-schedules" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">定时提醒</h1>
            <p class="page-desc">和聊天里说「10 分钟后提醒我开会」是<b>同一份数据</b>：到点会跑一次，并把结果推回当初提要求的那个对话（飞书、微信，或这里的控制台）。在这里改动保存即生效，不用重启。</p>
          </div>
          <div class="page-actions">
            <button type="button" class="btn ghost" id="scheduleReloadBtn">刷新</button>
            <button type="button" class="btn primary" id="scheduleNewBtn">＋ 新增提醒</button>
          </div>
        </div>
        <div class="banner warn" id="scheduleProblemBanner" hidden>
          <div class="banner-title">配置文件有问题</div>
          <ul class="plain-list" id="scheduleProblems"></ul>
        </div>
        <div class="table-wrap">
          <table class="data">
            <thead>
              <tr>
                <th>提醒</th>
                <th>时间</th>
                <th>下次触发</th>
                <th>推送目标</th>
                <th>上次结果</th>
                <th>执行记录</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="scheduleRows">
              <tr><td colspan="7"><div class="loading">加载中…</div></td></tr>
            </tbody>
          </table>
        </div>
        <div class="hint-line" id="scheduleFile">配置文件：~/.steve/reminders.json</div>

        <div class="card card-pad mt" id="scheduleRunsCard" hidden>
          <div class="card-head">
            <div>
              <div class="card-title" id="scheduleRunsTitle">执行记录</div>
              <div class="card-sub">每次跑完都会留一条：做了什么、用了哪些工具、写了哪些文件、是否推送成功。</div>
            </div>
            <button type="button" class="btn ghost small" id="scheduleRunsClose">关闭</button>
          </div>
          <div id="scheduleRunsBody"></div>
        </div>

        <div class="card card-pad mt" id="scheduleRunTraceCard" hidden>
          <div class="card-head">
            <div>
              <div class="card-title" id="scheduleRunTraceTitle">执行轨迹</div>
              <div class="card-sub">这一次运行里模型收到的提示词、每轮输出、调用的工具和结果。</div>
            </div>
            <button type="button" class="btn ghost small" id="scheduleRunTraceClose">关闭</button>
          </div>
          <div id="scheduleRunTraceBody"></div>
        </div>

        <div class="card card-pad mt" id="scheduleFormCard" hidden>
          <form id="scheduleForm" novalidate>
            <div class="card-head">
              <div>
                <div class="card-title" id="scheduleFormTitle">新增提醒</div>
                <div class="card-sub">cron 使用 5 段：分 时 日 月 周，例如 0 9 * * 1（每周一 09:00）。</div>
              </div>
              <button type="button" class="btn ghost small" id="scheduleCancelBtn">取消</button>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="sc-name">名称</label>
                <input id="sc-name" type="text" placeholder="例如 morning-brief" autocomplete="off">
                <span class="hint" id="scheduleNameHint">名称用于标识任务，保存后不可修改。</span>
              </div>
              <div class="field">
                <label for="sc-cron">cron（5 段）</label>
                <input id="sc-cron" type="text" class="mono" placeholder="0 9 * * 1" autocomplete="off">
                <span class="hint">分 时 日 月 周，例如 0 9 * * 1 表示每周一 09:00。</span>
              </div>
              <div class="field">
                <label for="sc-timezone">时区（可选）</label>
                <input id="sc-timezone" type="text" class="mono" placeholder="Asia/Shanghai" autocomplete="off">
                <span class="hint">不填就用这台机器的时区。</span>
              </div>
              <div class="field full">
                <label for="sc-prompt">到点要做的事</label>
                <textarea id="sc-prompt" placeholder="例如：整理今天的工作进展，并给出明天的建议。"></textarea>
              </div>
              <div class="field full">
                <label for="sc-plan">计划工具（一行一个，可留空）</label>
                <textarea id="sc-plan" class="mono" rows="3" placeholder="write&#10;edit&#10;run_command"></textarea>
                <span class="hint">执行时所有工具都可用、不会弹审批；这里只是记下这次任务预期用哪些工具，方便之后看执行记录。</span>
              </div>
              <div class="field">
                <label for="sc-deliver">推送方式</label>
                <select id="sc-deliver">
                  <option value="none">静默执行（只留执行记录）</option>
                  <option value="feishu">飞书</option>
                  <option value="wechat">微信</option>
                </select>
                <span class="hint">选「静默执行」时结果不推送，处理范围和生成的文件会出现在下面的执行记录里。</span>
              </div>
              <div class="field">
                <label for="sc-key">会话 ID（推送到聊天时必填）</label>
                <input id="sc-key" type="text" class="mono" placeholder="飞书 chat_id 或微信 user id" autocomplete="off">
                <span class="hint">推送到聊天时要填对方的会话 ID；不填或选静默都不会推送。</span>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn primary" id="scheduleSaveBtn">保存</button>
              <span class="muted small">保存即生效；到点直接执行，不会再要求审批，做了什么会写进执行记录。</span>
            </div>
          </form>
        </div>
      </section>

      <!-- 系统 -->
      <section class="view" id="view-system" hidden>
        <div class="page-head">
          <div>
            <h1 class="page-title">系统</h1>
            <p class="page-desc">运行时信息、日志设置与配置文件查看。</p>
          </div>
        </div>
        <div class="card-grid" id="systemGrid">
          <div class="stat"><div class="stat-label">加载中</div><div class="stat-value small">正在读取 system…</div></div>
        </div>
        <div class="stack">
          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">日志设置</div>
                <div class="card-sub">控制日志级别与日志目录；日志按小时切分写入该目录，留空用默认的 .steve/logs。</div>
              </div>
            </div>
            <form id="logForm" novalidate>
              <div class="form-grid">
                <div class="field">
                  <label for="logLevel">日志级别</label>
                  <select id="logLevel">
                    <option value="debug">debug</option>
                    <option value="info">info</option>
                    <option value="warn">warn</option>
                    <option value="error">error</option>
                  </select>
                </div>
                <div class="field">
                  <label for="logDir">日志目录</label>
                  <input id="logDir" type="text" class="mono" placeholder="留空用默认的 .steve/logs">
                </div>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="logSaveBtn">保存日志设置</button>
              </div>
            </form>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">上下文窗口</div>
                <div class="card-sub">模型一次能装下多少 token，以及单次回复最多写多少。史蒂夫按窗口决定何时压缩历史：值太小会早早丢上下文，值大过模型真实能力则请求会被服务商拒绝。保存后需要重启服务才生效。</div>
              </div>
              <span id="contextWindowBadge" class="badge muted">加载中</span>
            </div>
            <form id="contextForm" novalidate>
              <div class="form-grid">
                <div class="field">
                  <label for="contextWindow">窗口大小（tokens）</label>
                  <input id="contextWindow" type="number" class="mono" min="1000" max="10000000" step="1000" placeholder="350000" inputmode="numeric">
                  <div class="card-sub" id="contextWindowHint"></div>
                </div>
                <div class="field">
                  <label for="maxTokens">单次回复上限（tokens）</label>
                  <input id="maxTokens" type="number" class="mono" min="1000" max="10000000" step="1000" placeholder="8192" inputmode="numeric">
                  <div class="card-sub" id="maxTokensHint"></div>
                </div>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="contextSaveBtn">保存窗口设置</button>
              </div>
            </form>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">角色设定</div>
                <div class="card-sub">史蒂夫自带身份与工作方式；这里写你的额外要求，会叠加在内置提示词之上。留空表示不加。</div>
              </div>
            </div>
            <form id="personaForm" novalidate>
              <div class="field">
                <label for="persona">额外要求</label>
                <textarea id="persona" class="mono" rows="5" placeholder="例如：回答用中文，先给结论；涉及线上数据时先说明风险再动手。"></textarea>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn primary" id="personaSaveBtn">保存角色设定</button>
              </div>
            </form>
          </div>

          <div class="card card-pad">
            <div class="card-head">
              <div>
                <div class="card-title">原始配置文件</div>
                <div class="card-sub" id="fileMeta">选择文件查看内容，默认掩码敏感值。</div>
              </div>
              <label class="check-inline"><input type="checkbox" id="fileReveal"> 显示敏感值</label>
            </div>
            <div class="row">
              <select id="fileSelect" class="mono" aria-label="选择配置文件">
                <option value=".steve/.env">.steve/.env</option>
                <option value=".steve/admin.json">.steve/admin.json</option>
                <option value=".steve/watch.json">.steve/watch.json</option>
                <option value=".steve/mcp.json">.steve/mcp.json</option>
              </select>
              <span id="fileMaskBadge" class="badge muted">掩码</span>
              <button type="button" class="btn secondary small" id="fileReloadBtn">重新读取</button>
            </div>
            <pre class="code mt" id="fileContent">加载中…</pre>
          </div>

          <div class="card card-pad danger-zone">
            <div class="card-head">
              <div>
                <div class="card-title">危险区</div>
                <div class="card-sub">重启由 supervisor 接管，进行中的请求可能中断。</div>
              </div>
            </div>
            <div class="page-actions">
              <button type="button" class="btn danger" id="restartDangerBtn">重启服务</button>
              <button type="button" class="btn secondary" id="clearTokenBtn">清除本地 Token</button>
            </div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <div class="login-wrap" id="loginWrap" hidden>
    <form class="login-card" id="loginForm">
      <div class="login-icon" aria-hidden="true"><svg class="icon icon-lg" viewBox="0 0 24 24"><path d="M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3M12 15v2"/></svg></div>
      <h2>需要访问令牌</h2>
      <p id="loginHint">请输入管理后台 Token。令牌只保存在当前浏览器的 localStorage 中。</p>
      <label class="sr-only" for="loginToken">Token</label>
      <input id="loginToken" type="password" placeholder="粘贴访问 Token" autocomplete="current-password">
      <button type="submit" class="btn primary">保存并登录</button>
    </form>
  </div>
  <div class="modal-backdrop" id="modelPicker" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modelPickerTitle">
      <div class="modal-head">
        <div class="modal-title" id="modelPickerTitle">选择模型</div>
        <button type="button" class="icon-btn" id="modelPickerClose" aria-label="关闭"><svg class="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>
      <div class="modal-body">
        <input type="text" id="modelPickerSearch" placeholder="搜索模型 ID 或厂商…" autocomplete="off">
        <div class="hint" id="modelPickerHint">正在加载模型…</div>
        <div class="picker-list" id="modelPickerList"></div>
      </div>
      <div class="modal-foot">
        <span class="muted small" id="modelPickerCount">已选 0 个</span>
        <button type="button" class="btn ghost" id="modelPickerCancel">取消</button>
        <button type="button" class="btn primary" id="modelPickerConfirm">确认</button>
      </div>
    </div>
  </div>
  <div class="modal-backdrop" id="wechatLogin" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="wechatLoginTitle">
      <div class="modal-head">
        <div class="modal-title" id="wechatLoginTitle">微信扫码登录</div>
        <button type="button" class="icon-btn" id="wechatLoginClose" aria-label="关闭"><svg class="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>
      <div class="modal-body">
        <p class="muted small" id="wechatLoginNote">用手机微信扫描下面的二维码，并在手机上确认登录。</p>
        <div class="wechat-qr" id="wechatQr">
          <div class="loading" id="wechatQrLoading">正在获取二维码…</div>
          <img id="wechatQrImage" alt="微信登录二维码" hidden>
        </div>
      </div>
      <div class="modal-foot">
        <span class="muted small" id="wechatLoginStatus">等待扫码…</span>
        <button type="button" class="btn ghost" id="wechatLoginCancel">取消</button>
      </div>
    </div>
  </div>
  <div class="toasts" id="toasts" aria-live="polite"></div>
</div>
<script>
(function () {
  "use strict";

  var VIEWS = ["overview", "providers", "gateways", "search", "permissions", "mcp", "skills", "memory", "extensions", "sessions", "traces", "schedules", "system"];
  var TOKEN_KEY = "steve-admin-token";
  var THEME_KEY = "steve-admin-theme";
  var NEWLINE = String.fromCharCode(10);
  var TAB = String.fromCharCode(9);
  var CR = String.fromCharCode(13);

  var state = {
    token: "",
    overview: null,
    overviewBase: null,
    providers: [],
    activeProviderId: "",
    editingProviderId: "",
    modelRows: [],
    catalog: [],
    catalogUrl: "",
    pickerSelected: {},
    gateways: null,
    search: null,
    permissions: null,
    permissionLevel: "workspace",
    permissionDirs: [],
    mcp: null,
    mcpServers: [],
    skills: null,
    skillDetail: null,
    editingSkill: "",
    memory: null,
    editingMemory: "",
    pi: null,
    piDetail: null,
    piDetailData: null,
    sessions: null,
    approvals: [],
    approvalsTimer: null,
    schedules: [],
    reminderProblems: [],
    reminderCounts: null,
    traceStreamId: "",
    trace: null,
    traceChannels: [],
    traceHistory: [],
    traceWindow: null,
    traceRange: null,
    traceBaseRange: null,
    traceZoom: null,
    traceReveal: false,
    watchFile: "",
    editingScheduleName: "",
    system: null,
    sysFiles: [],
    filePath: ".steve/.env",
    fileReveal: false,
    current: "overview",
    errorTimer: null
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function valueOf(id) {
    var element = byId(id);
    return element && typeof element.value === "string" ? element.value : "";
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }

  function escapeHtml(value) {
    var text = value === undefined || value === null ? "" : String(value);
    var out = "";
    for (var index = 0; index < text.length; index++) {
      var character = text.charAt(index);
      if (character === "&") out += "&amp;";
      else if (character === "<") out += "&lt;";
      else if (character === ">") out += "&gt;";
      else if (character === '"') out += "&quot;";
      else if (character === "'") out += "&#39;";
      else out += character;
    }
    return out;
  }

  function display(value) {
    if (value === undefined || value === null || value === "") return "—";
    return String(value);
  }

  function pad2(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function formatDuration(ms) {
    var totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var days = Math.floor(totalSeconds / 86400);
    var hours = Math.floor((totalSeconds % 86400) / 3600);
    var minutes = Math.floor((totalSeconds % 3600) / 60);
    var seconds = totalSeconds % 60;
    var text = "";
    if (days > 0) text += days + " 天 ";
    text += pad2(hours) + ":" + pad2(minutes) + ":" + pad2(seconds);
    return text;
  }

  function formatBytes(bytes) {
    var size = Number(bytes);
    if (!size || size < 0) return "0 B";
    var units = ["B", "KB", "MB", "GB"];
    var index = 0;
    while (size >= 1024 && index < units.length - 1) {
      size = size / 1024;
      index++;
    }
    return (index === 0 ? String(Math.round(size)) : size.toFixed(1)) + " " + units[index];
  }

  function formatTime(value) {
    var date;
    if (typeof value === "number") {
      date = new Date(value < 100000000000 ? value * 1000 : value);
    } else if (typeof value === "string" && value) {
      date = new Date(value);
    } else {
      return "—";
    }
    if (!date || isNaN(date.getTime())) return "—";
    return date.toLocaleString("zh-CN", { hour12: false });
  }

  function splitWords(value) {
    var text = String(value || "");
    var words = [];
    var current = "";
    for (var index = 0; index < text.length; index++) {
      var character = text.charAt(index);
      if (character === " " || character === NEWLINE || character === TAB || character === CR) {
        if (current) {
          words.push(current);
          current = "";
        }
      } else {
        current += character;
      }
    }
    if (current) words.push(current);
    return words;
  }

  function parseList(raw) {
    var text = String(raw || "").split(NEWLINE).join(",");
    var parts = text.split(",");
    var out = [];
    for (var index = 0; index < parts.length; index++) {
      var item = parts[index].trim();
      if (item && out.indexOf(item) < 0) out.push(item);
    }
    return out;
  }

  function badge(text, kind) {
    return '<span class="badge ' + escapeHtml(kind || "muted") + '">' + escapeHtml(text) + "</span>";
  }

  function kvRow(label, valueHtml) {
    return '<div class="kv"><span class="kv-key">' + escapeHtml(label) + '</span><span class="kv-val">' + valueHtml + "</span></div>";
  }

  function statCard(label, valueHtml, options) {
    options = options || {};
    var classes = "stat";
    var valueClasses = "stat-value";
    if (options.wide) classes += " stat-wide";
    if (options.mono) valueClasses += " mono";
    if (options.small) valueClasses += " small";
    var hint = options.hint ? '<div class="stat-hint">' + options.hint + "</div>" : "";
    return '<div class="' + classes + '"><div class="stat-label">' + escapeHtml(label) + '</div><div class="' + valueClasses + '">' + valueHtml + "</div>" + hint + "</div>";
  }

  function closestButton(target) {
    var node = target;
    while (node && node !== document) {
      if (node.nodeType === 1 && node.tagName === "BUTTON") return node;
      node = node.parentNode;
    }
    return null;
  }

  /* ---------- 主题、提示与连接状态 ---------- */

  function applyTheme(theme, persist) {
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    var button = byId("themeToggle");
    if (button) {
      // 深色主题下显示太阳（点它切回浅色），浅色主题下显示月亮。
      button.innerHTML = next === "dark"
        ? '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
        : '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/></svg>';
      button.title = next === "dark" ? "切换到浅色主题" : "切换到深色主题";
    }
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (error) {
        /* localStorage 不可用时忽略 */
      }
    }
  }

  function toast(message, kind) {
    var wrap = byId("toasts");
    if (!wrap) return;
    var element = document.createElement("div");
    element.className = "toast" + (kind === "success" ? " ok" : kind === "error" ? " err" : "");
    element.textContent = String(message);
    wrap.appendChild(element);
    setTimeout(function () {
      element.classList.add("out");
      setTimeout(function () {
        if (element.parentNode) element.parentNode.removeChild(element);
      }, 220);
    }, 3000);
  }

  function showError(message) {
    var bar = byId("errorBar");
    var text = byId("errorText");
    if (!bar || !text) return;
    text.textContent = message ? String(message) : "请求失败";
    bar.hidden = false;
    clearTimeout(state.errorTimer);
    state.errorTimer = setTimeout(function () {
      bar.hidden = true;
    }, 8000);
  }

  function hideError() {
    var bar = byId("errorBar");
    if (bar) bar.hidden = true;
    clearTimeout(state.errorTimer);
  }

  function setConn(stateName, label) {
    var conn = byId("connStatus");
    var text = byId("connText");
    if (conn) conn.setAttribute("data-state", stateName);
    if (text) text.textContent = label;
  }

  function fail(error) {
    if (error && error.auth) return;
    showError(error && error.message ? error.message : "请求失败");
  }

  /* ---------- 请求与登录 ---------- */

  function api(path, options) {
    options = options || {};
    var headers = { "Content-Type": "application/json" };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    var init = { method: options.method || "GET", headers: headers };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    return fetch(path, init).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (parseError) {
            data = null;
          }
        }
        if (response.status === 401) {
          showLogin("登录状态已失效，请重新输入 Token。");
          setConn("bad", "未登录");
          var authError = new Error("unauthorized");
          authError.auth = true;
          throw authError;
        }
        if (!response.ok) {
          var message = data && data.error ? String(data.error) : "请求失败（HTTP " + response.status + "）";
          throw new Error(message);
        }
        setConn("ok", "已连接");
        return data;
      });
    }, function (networkError) {
      setConn("bad", "连接失败");
      var message = networkError && networkError.message ? networkError.message : "无法连接服务";
      throw new Error("网络错误：" + message);
    });
  }

  function showLogin(message) {
    var wrap = byId("loginWrap");
    if (!wrap) return;
    var hint = byId("loginHint");
    if (hint && message) hint.textContent = message;
    var wasHidden = wrap.hidden;
    wrap.hidden = false;
    if (!wasHidden) return;
    var input = byId("loginToken");
    if (input) {
      input.value = "";
      setTimeout(function () {
        try {
          input.focus();
        } catch (focusError) {
          /* 忽略 */
        }
      }, 30);
    }
  }

  function hideLogin() {
    var wrap = byId("loginWrap");
    if (wrap) wrap.hidden = true;
  }

  function clearToken() {
    if (!window.confirm("清除本地 Token 并重新登录？")) return;
    state.token = "";
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (error) {
      /* 忽略 */
    }
    showLogin("已清除本地 Token，请重新输入。");
  }

  /* ---------- 路由 ---------- */

  function parseHash() {
    var raw = String(location.hash || "").replace("#", "");
    return VIEWS.indexOf(raw) >= 0 ? raw : "overview";
  }

  function closeSidebar() {
    var sidebar = byId("sidebar");
    var scrim = byId("scrim");
    var toggle = byId("navToggle");
    if (sidebar) sidebar.classList.remove("open");
    if (scrim) scrim.classList.remove("open");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
  }

  function toggleSidebar() {
    var sidebar = byId("sidebar");
    if (!sidebar) return;
    var scrim = byId("scrim");
    var toggle = byId("navToggle");
    var open = !sidebar.classList.contains("open");
    if (open) sidebar.classList.add("open");
    else sidebar.classList.remove("open");
    if (scrim) {
      if (open) scrim.classList.add("open");
      else scrim.classList.remove("open");
    }
    if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function applyRoute() {
    var name = parseHash();
    state.current = name;
    if (location.hash && String(location.hash).replace("#", "") !== name) {
      try {
        history.replaceState(null, "", "#" + name);
      } catch (error) {
        /* 忽略 */
      }
    }
    for (var index = 0; index < VIEWS.length; index++) {
      var view = VIEWS[index];
      var section = byId("view-" + view);
      if (section) section.hidden = view !== name;
      var link = document.querySelector('.nav-item[data-view="' + view + '"]');
      if (link) {
        if (view === name) link.classList.add("active");
        else link.classList.remove("active");
      }
    }
    closeSidebar();
    if (!state.token) {
      showLogin();
      return;
    }
    loadCurrent();
  }

  function loadCurrent() {
    if (!state.token) {
      showLogin();
      return;
    }
    if (state.current === "providers") loadProviders();
    else if (state.current === "gateways") loadGateways();
    else if (state.current === "search") loadSearch();
    else if (state.current === "permissions") loadPermissions();
    else if (state.current === "mcp") loadMcp();
    else if (state.current === "skills") loadSkills();
    else if (state.current === "memory") loadMemory();
    else if (state.current === "extensions") loadPi();
    else if (state.current === "sessions") loadSessions();
    else if (state.current === "traces") loadTraces();
    else if (state.current === "schedules") loadSchedules();
    else if (state.current === "system") loadSystem();
    else loadOverview();
  }

  /* ---------- 概览 ---------- */

  function updateVersionChip(version) {
    var chip = byId("brandVersion");
    if (!chip) return;
    if (!version) {
      chip.textContent = "v—";
      return;
    }
    var text = String(version);
    chip.textContent = text.charAt(0) === "v" ? text : "v" + text;
  }

  function loadOverview() {
    return api("/admin/api/overview").then(function (data) {
      state.overview = data || {};
      state.overviewBase = {
        uptimeMs: Number(data && data.uptimeMs) || 0,
        at: Date.now()
      };
      updateVersionChip(data && data.version);
      renderOverview();
    }).catch(fail);
  }

  function tickUptime() {
    var base = state.overviewBase;
    if (!base) return;
    var element = byId("uptimeValue");
    if (!element) return;
    element.textContent = formatDuration(base.uptimeMs + (Date.now() - base.at));
  }

  function pollOverview() {
    if (!state.token) return;
    if (typeof document.visibilityState === "string" && document.visibilityState === "hidden") return;
    api("/admin/api/overview").then(function (data) {
      state.overview = data || {};
      state.overviewBase = {
        uptimeMs: Number(data && data.uptimeMs) || 0,
        at: Date.now()
      };
      updateVersionChip(data && data.version);
      if (state.current === "overview") renderOverview();
    }).catch(function (error) {
      if (!error || !error.auth) setConn("bad", "连接失败");
    });
  }

  function renderOverview() {
    var overview = state.overview;
    var grid = byId("overviewGrid");
    if (!overview || !grid) return;
    renderModelBanner(overview.configState);
    var feishu = overview.feishu || {};
    var feishuBadge = feishu.configured === true ? badge("已配置", "ok") : badge("未配置", "muted");
    var watchBadge = overview.watchEnabled ? badge("on", "ok") : badge("off", "muted");
    var providerCount = Number(overview.providerCount) || 0;
    var versionText = overview.version ? String(overview.version) : "—";
    if (versionText !== "—" && versionText.charAt(0) !== "v") versionText = "v" + versionText;
    var base = state.overviewBase;
    var uptime = formatDuration(base ? base.uptimeMs + (Date.now() - base.at) : 0);
    var html = "";
    html += statCard("版本", escapeHtml(versionText));
    html += statCard("Node 版本", escapeHtml(display(overview.node)), { mono: true });
    html += statCard("运行时长", '<span id="uptimeValue">' + escapeHtml(uptime) + "</span>", { mono: true, hint: "实时计时，每 5 秒与服务端校准" });
    html += statCard("PID", escapeHtml(display(overview.pid)), { mono: true });
    var modelState = overview.configState || {};
    var modelValue = modelState.source === "none" || !modelState.source
      ? badge("未配置", "warn")
      : escapeHtml(modelState.source === "env" ? ".env 提供" : display(overview.activeProvider));
    html += statCard("当前模型来源", modelValue, {
      small: true,
      hint: modelState.source === "none" ? "服务在运行，但发消息会提示去配置供应商" : "改完即刻生效，不需要重启"
    });
    html += statCard("供应商数量", escapeHtml(String(providerCount)), { small: true, hint: "已配置的模型供应商" });
    html += statCard("飞书网关", feishuBadge, { small: true });
    html += statCard("Watch", watchBadge, { small: true, hint: "watch.json 触发器" });
    html += statCard("日志级别", badge(display(overview.logLevel), "info"), { small: true });
    html += statCard("工作目录", escapeHtml(display(overview.cwd)), { mono: true, small: true, wide: true });
    html += statCard("streams 目录", escapeHtml(display(overview.streamsDir)), { mono: true, small: true, wide: true });
    html += statCard("日志目录", escapeHtml(display(overview.logDir)), { mono: true, small: true, wide: true });
    grid.innerHTML = html;
  }

  /* ---------- 模型供应商 ---------- */

  function loadProviders() {
    return api("/admin/api/providers").then(function (data) {
      state.providers = data && Array.isArray(data.providers) ? data.providers : [];
      state.activeProviderId = data && data.activeProviderId ? String(data.activeProviderId) : "";
      renderProviders();
      // The banner lives on the overview data; refresh it so saving a provider
      // makes it disappear now rather than on the next 5-second poll.
      pollOverview();
    }).catch(fail);
  }

  function findProvider(id) {
    for (var index = 0; index < state.providers.length; index++) {
      var provider = state.providers[index];
      if (provider && provider.id !== undefined && provider.id !== null && String(provider.id) === String(id)) return provider;
    }
    return null;
  }

  function renderProviders() {
    var rows = byId("providerRows");
    var summary = byId("providerSummary");
    if (summary) {
      summary.textContent = state.providers.length
        ? "共 " + state.providers.length + " 个供应商" + (state.activeProviderId ? " · 激活 ID：" + state.activeProviderId : "")
        : "尚未配置供应商";
    }
    if (!rows) return;
    if (!state.providers.length) {
      rows.innerHTML = '<tr><td colspan="8"><div class="empty">还没有配置模型供应商，点击右上角「新增供应商」开始。</div></td></tr>';
      return;
    }
    var html = "";
    for (var index = 0; index < state.providers.length; index++) {
      var provider = state.providers[index];
      var id = provider.id === undefined || provider.id === null ? "" : String(provider.id);
      var isActive = provider.active === true || (!!state.activeProviderId && !!id && state.activeProviderId === id);
      var models = Array.isArray(provider.models) ? provider.models : [];
      var modelTitle = models.length ? models.join(", ") : "无";
      var actions = "";
      actions += '<button type="button" class="btn secondary small" data-act="edit" data-id="' + escapeHtml(id) + '">编辑</button>';
      if (!isActive) actions += '<button type="button" class="btn primary small" data-act="activate" data-id="' + escapeHtml(id) + '">激活</button>';
      actions += '<button type="button" class="btn danger small" data-act="delete" data-id="' + escapeHtml(id) + '">删除</button>';
      html += "<tr>";
      html += '<td class="cell-strong">' + escapeHtml(display(provider.name)) + "</td>";
      html += '<td class="cell-mono">' + escapeHtml(display(provider.baseUrl)) + "</td>";
      html += '<td class="cell-mono">' + escapeHtml(display(provider.defaultModel)) + "</td>";
      html += '<td><span title="' + escapeHtml(modelTitle) + '">' + escapeHtml(String(models.length)) + " 个</span></td>";
      html += "<td>" + (provider.reasoning === true ? badge("开启", "ok") : badge("关闭", "muted")) + "</td>";
      html += "<td>" + (provider.images === false ? badge("不支持", "muted") : badge("支持", "ok")) + "</td>";
      // Header names only: values are on the edit form, and the row stays narrow.
      var headerNames = provider && provider.headers && typeof provider.headers === "object" ? Object.keys(provider.headers) : [];
      html += "<td>" + (headerNames.length === 0 ? badge("无", "muted") : badge(String(headerNames.length) + " 个", "info") + ' <span class="hint" title="' + escapeHtml(headerNames.join(", ")) + '">' + escapeHtml(headerNames.slice(0, 2).join(", ")) + (headerNames.length > 2 ? " …" : "") + "</span>") + "</td>";
      html += "<td>" + (isActive ? badge("激活中", "info") : badge("未激活", "muted")) + "</td>";
      html += '<td><div class="cell-actions">' + actions + "</div></td>";
      html += "</tr>";
    }
    rows.innerHTML = html;
  }

  function onProviderRowClick(event) {
    var button = closestButton(event.target);
    if (!button) return;
    var action = button.getAttribute("data-act");
    var id = button.getAttribute("data-id") || "";
    if (action === "edit") {
      var provider = findProvider(id);
      if (provider) openProviderForm(provider);
    } else if (action === "delete") {
      deleteProvider(id);
    } else if (action === "activate") {
      activateProvider(id);
    }
  }

  /** Request headers as one "名称: 值" line each (values may contain colons, e.g. URLs). */
  function headersToText(headers) {
    if (!headers || typeof headers !== "object") return "";
    return Object.keys(headers).map(function (name) {
      return name + ": " + String(headers[name]);
    }).join(NEWLINE);
  }

  /**
   * Parses the textarea back into an object. Returns null on a malformed line so
   * the form can refuse to save instead of silently dropping a header.
   */
  function parseHeadersText(text) {
    var out = {};
    var lines = String(text || "").split(NEWLINE);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === "#") continue;
      var separator = line.indexOf(":");
      if (separator <= 0) return null;
      var name = line.slice(0, separator).trim();
      var value = line.slice(separator + 1).trim();
      if (!name) return null;
      out[name] = value;
    }
    return out;
  }

  function openProviderForm(provider) {
    state.editingProviderId = provider && provider.id !== undefined && provider.id !== null ? String(provider.id) : "";
    var card = byId("providerFormCard");
    if (!card) return;
    card.hidden = false;
    var title = byId("providerFormTitle");
    if (title) title.textContent = state.editingProviderId ? "编辑供应商" : "新增供应商";
    var nameInput = byId("pv-name");
    if (nameInput) nameInput.value = provider ? String(provider.name || "") : "";
    var baseInput = byId("pv-baseUrl");
    if (baseInput) baseInput.value = provider ? String(provider.baseUrl || "") : "";
    var keyInput = byId("pv-apiKey");
    if (keyInput) {
      keyInput.value = "";
      keyInput.placeholder = state.editingProviderId ? "留空保持不变" : "输入 API Key（可留空）";
    }
    var modelInput = byId("pv-defaultModel");
    if (modelInput) modelInput.value = provider ? String(provider.defaultModel || "") : "";
    state.modelRows = provider && Array.isArray(provider.models) ? provider.models.map(function (id) { return { id: String(id) }; }) : [];
    renderModelRows();
    var modelsHint = byId("pv-modelsHint");
    if (modelsHint) modelsHint.textContent = "「选择模型」从供应商的 /v1/models 拉取并按需勾选；也可以手动添加模型 ID。";
    enrichModelRows(provider);
    var reasoningInput = byId("pv-reasoning");
    if (reasoningInput) reasoningInput.checked = !!(provider && provider.reasoning);
    var imagesInput = byId("pv-images");
    if (imagesInput) imagesInput.checked = !(provider && provider.images === false);
    var headersInput = byId("pv-headers");
    if (headersInput) headersInput.value = headersToText(provider && provider.headers);
    var hostsInput = byId("pv-hosts");
    if (hostsInput) hostsInput.value = provider && Array.isArray(provider.hosts) ? provider.hosts.join(", ") : "";
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (scrollError) {
      /* 忽略 */
    }
    if (nameInput) nameInput.focus();
  }

  function formatModelSize(value) {
    if (typeof value !== "number" || !isFinite(value) || value <= 0) return "";
    if (value >= 1000000) return String(Math.round((value / 1000000) * 10) / 10) + "M";
    if (value >= 1000) return String(Math.round(value / 1000)) + "K";
    return String(value);
  }

  function formatModelSpec(model) {
    var parts = [];
    var context = formatModelSize(model.contextWindow);
    if (context) parts.push(context + " 上下文");
    var output = formatModelSize(model.maxTokens);
    if (output) parts.push("输出 " + output);
    if (model.ownedBy) parts.push(String(model.ownedBy));
    return parts.length ? parts.join(" · ") : "规格未知";
  }

  function renderModelRows() {
    var wrap = byId("pv-modelRows");
    if (!wrap) return;
    if (!state.modelRows.length) {
      wrap.innerHTML = '<div class="empty-row">还没有模型，点击“选择模型”拉取，或“手动添加”。</div>';
      return;
    }
    var html = "";
    for (var index = 0; index < state.modelRows.length; index++) {
      var row = state.modelRows[index];
      var spec = formatModelSpec(row);
      html += '<div class="model-row" data-index="' + index + '">';
      html += '<input type="text" class="mono" data-role="id" value="' + escapeHtml(row.id) + '" placeholder="模型 ID（实际请求名）" autocomplete="off">';
      html += '<span class="model-spec" title="' + escapeHtml(spec) + '">' + escapeHtml(spec) + "</span>";
      html += '<button type="button" class="icon-btn" data-role="remove" aria-label="删除这个模型"><svg class="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
      html += "</div>";
    }
    wrap.innerHTML = html;
  }

  function addManualModel() {
    state.modelRows.push({ id: "" });
    renderModelRows();
    var wrap = byId("pv-modelRows");
    var inputs = wrap ? wrap.querySelectorAll('[data-role="id"]') : [];
    var last = inputs.length ? inputs[inputs.length - 1] : null;
    if (last) last.focus();
  }

  function currentModelPayload() {
    var baseUrl = valueOf("pv-baseUrl").trim();
    if (!baseUrl) return null;
    var payload = { baseUrl: baseUrl };
    if (state.editingProviderId) payload.id = state.editingProviderId;
    var apiKey = valueOf("pv-apiKey").trim();
    if (apiKey) payload.apiKey = apiKey;
    // Unsaved header edits travel with the request: fixing a 400 gateway needs the
    // session header on the very listing that reports the 400.
    var headers = parseHeadersText(valueOf("pv-headers"));
    if (headers) payload.headers = headers;
    var hosts = parseList(valueOf("pv-hosts"));
    if (hosts.length > 0) payload.hosts = hosts;
    return payload;
  }

  function requestModelCatalog() {
    var payload = currentModelPayload();
    if (payload === null) return Promise.reject(new Error("先填写 Base URL 再选择模型"));
    return api("/admin/api/providers/models", { method: "POST", body: payload });
  }

  /** Fill spec columns for already-selected models when the provider can be queried. */
  function enrichModelRows(provider) {
    if (!provider || !provider.id || !Array.isArray(provider.models) || provider.models.length === 0) return;
    requestModelCatalog().then(function (data) {
      var items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) return;
      for (var index = 0; index < state.modelRows.length; index++) {
        var row = state.modelRows[index];
        for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
          if (String(items[itemIndex].id) !== String(row.id)) continue;
          row.contextWindow = items[itemIndex].contextWindow;
          row.maxTokens = items[itemIndex].maxTokens;
          row.ownedBy = items[itemIndex].ownedBy;
          break;
        }
      }
      renderModelRows();
    }).catch(function () {
      /* 供应商不可达时静默：规格列显示“规格未知”，模型 ID 仍然可编辑。 */
    });
  }

  function updatePickerCount() {
    var element = byId("modelPickerCount");
    if (!element) return;
    element.textContent = "已选 " + pickedModelIds().length + " 个";
  }

  function pickedModelIds() {
    var ids = [];
    for (var id in state.pickerSelected) {
      if (Object.prototype.hasOwnProperty.call(state.pickerSelected, id) && state.pickerSelected[id] === true) ids.push(id);
    }
    return ids;
  }

  function renderPickerList() {
    var list = byId("modelPickerList");
    if (!list) return;
    var search = byId("modelPickerSearch");
    var keyword = search ? String(search.value || "").trim().toLowerCase() : "";
    var html = "";
    var visible = 0;
    for (var index = 0; index < state.catalog.length; index++) {
      var model = state.catalog[index];
      var haystack = String(model.id).toLowerCase();
      var owner = model.ownedBy ? String(model.ownedBy).toLowerCase() : "";
      if (keyword !== "" && haystack.indexOf(keyword) === -1 && owner.indexOf(keyword) === -1) continue;
      visible += 1;
      var checked = state.pickerSelected[model.id] === true;
      html += '<label class="picker-row' + (checked ? " selected" : "") + '">';
      html += '<input type="checkbox" data-model="' + escapeHtml(model.id) + '"' + (checked ? " checked" : "") + ">";
      html += '<span class="picker-id mono">' + escapeHtml(model.id) + "</span>";
      html += '<span class="picker-spec">' + escapeHtml(formatModelSpec(model)) + "</span>";
      html += "</label>";
    }
    if (visible === 0) html = '<div class="empty-row">没有匹配的模型。</div>';
    list.innerHTML = html;
    updatePickerCount();
  }

  function openModelPicker() {
    var modal = byId("modelPicker");
    var list = byId("modelPickerList");
    var hint = byId("modelPickerHint");
    if (!modal || !list) return;
    var search = byId("modelPickerSearch");
    if (search) search.value = "";
    state.pickerSelected = {};
    for (var index = 0; index < state.modelRows.length; index++) {
      if (state.modelRows[index].id !== "") state.pickerSelected[state.modelRows[index].id] = true;
    }
    state.catalog = [];
    state.catalogUrl = "";
    modal.hidden = false;
    list.innerHTML = '<div class="loading">正在从供应商获取模型…</div>';
    if (hint) hint.textContent = "正在请求 /v1/models…";
    requestModelCatalog().then(function (data) {
      var items = Array.isArray(data.items) ? data.items : [];
      if (!items.length && Array.isArray(data.models)) {
        for (var modelIndex = 0; modelIndex < data.models.length; modelIndex++) items.push({ id: data.models[modelIndex] });
      }
      state.catalog = items;
      state.catalogUrl = data.url || "";
      if (hint) hint.textContent = "已从 " + (state.catalogUrl || "/v1/models") + " 获取 " + items.length + " 个模型，勾选后点确认。";
      renderPickerList();
    }).catch(function (error) {
      list.innerHTML = '<div class="empty-row">' + escapeHtml(error && error.message ? error.message : "获取模型失败") + "</div>";
      if (hint) hint.textContent = "没有取到模型列表；可以直接用“手动添加”填写模型 ID。";
    });
    if (search) search.focus();
  }

  function closeModelPicker() {
    var modal = byId("modelPicker");
    if (modal) modal.hidden = true;
  }

  function onPickerChange(event) {
    var input = event.target;
    if (!input || input.getAttribute("data-model") === null) return;
    var id = input.getAttribute("data-model");
    if (input.checked) state.pickerSelected[id] = true;
    else delete state.pickerSelected[id];
    var row = input.parentElement;
    if (row && row.classList) row.classList.toggle("selected", !!input.checked);
    updatePickerCount();
  }

  function confirmModelPicker() {
    var ids = pickedModelIds();
    var rows = [];
    for (var idIndex = 0; idIndex < ids.length; idIndex++) {
      var id = ids[idIndex];
      var found = null;
      for (var catalogIndex = 0; catalogIndex < state.catalog.length; catalogIndex++) {
        if (String(state.catalog[catalogIndex].id) === id) {
          found = state.catalog[catalogIndex];
          break;
        }
      }
      rows.push({ id: id, contextWindow: found ? found.contextWindow : undefined, maxTokens: found ? found.maxTokens : undefined, ownedBy: found ? found.ownedBy : undefined });
    }
    rows.sort(function (left, right) { return String(left.id).localeCompare(String(right.id)); });
    state.modelRows = rows;
    closeModelPicker();
    renderModelRows();
    toast(ids.length === 0 ? "已清空模型列表" : "已选择 " + ids.length + " 个模型", "success");
  }

  function closeProviderForm() {
    state.editingProviderId = "";
    state.modelRows = [];
    renderModelRows();
    closeModelPicker();
    var card = byId("providerFormCard");
    if (card) card.hidden = true;
    var keyInput = byId("pv-apiKey");
    if (keyInput) keyInput.value = "";
  }

  function saveProvider() {
    var name = valueOf("pv-name").trim();
    if (!name) {
      toast("请填写供应商名称", "error");
      var nameInput = byId("pv-name");
      if (nameInput) nameInput.focus();
      return;
    }
    var provider = {
      name: name,
      baseUrl: valueOf("pv-baseUrl").trim(),
      defaultModel: valueOf("pv-defaultModel").trim(),
      models: state.modelRows.map(function (row) { return String(row.id || "").trim(); }).filter(function (id) { return id !== ""; }),
      reasoning: !!(byId("pv-reasoning") && byId("pv-reasoning").checked),
      images: !!(byId("pv-images") && byId("pv-images").checked)
    };
    var headers = parseHeadersText(valueOf("pv-headers"));
    if (headers === null) {
      toast("自定义请求头格式不对，每行一个「名称: 值」", "error");
      var headersInput = byId("pv-headers");
      if (headersInput) headersInput.focus();
      return;
    }
    if (Object.keys(headers).length > 0) provider.headers = headers;
    var hosts = parseList(valueOf("pv-hosts"));
    if (hosts.length > 0) provider.hosts = hosts;
    if (state.editingProviderId) provider.id = state.editingProviderId;
    var apiKey = valueOf("pv-apiKey").trim();
    if (apiKey) provider.apiKey = apiKey;
    var button = byId("providerSaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/providers/save", { method: "POST", body: { provider: provider } }).then(function (data) {
      setBusy(button, false);
      closeProviderForm();
      if (data && data.restartRequired === false) {
        toast(data.configState && data.configState.source === "console" ? "供应商已保存，下一条消息就会用上" : "供应商已保存", "success");
      } else {
        toast("供应商已保存，需重启服务生效", "success");
        showRestartBanner();
      }
      return loadProviders();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function deleteProvider(id) {
    var provider = findProvider(id);
    var name = provider ? String(provider.name || "") : String(id);
    if (!window.confirm("确定删除供应商「" + name + "」吗？删除后立即生效。")) return;
    api("/admin/api/providers/delete", { method: "POST", body: { id: provider ? provider.id : id } }).then(function (data) {
      if (data && data.restartRequired === false) {
        toast("供应商已删除", "success");
      } else {
        toast("供应商已删除，需重启服务生效", "success");
        showRestartBanner();
      }
      return loadProviders();
    }).catch(fail);
  }

  function activateProvider(id) {
    var provider = findProvider(id);
    api("/admin/api/providers/activate", { method: "POST", body: { id: provider ? provider.id : id } }).then(function (data) {
      if (data && data.restartRequired === false) {
        toast("已切换激活供应商，下一条消息就会用上", "success");
      } else {
        toast("已切换激活供应商，需重启服务生效", "success");
        showRestartBanner();
      }
      return loadProviders();
    }).catch(fail);
  }

  /* ---------- 网关 ---------- */

  function loadGateways() {
    return api("/admin/api/gateways").then(function (data) {
      state.gateways = data || {};
      renderGateways();
    }).catch(fail);
  }

  function renderGateways() {
    var data = state.gateways || {};
    var feishu = data.feishu || {};
    var hasAny = !!(feishu.appIdMasked || feishu.hasSecret || feishu.hasVerificationToken || feishu.hasEncryptKey);
    var statusElement = byId("feishuStatus");
    if (statusElement) {
      if (feishu.configured === true) statusElement.innerHTML = badge("已配置", "ok");
      else if (hasAny) statusElement.innerHTML = badge("部分配置", "warn");
      else statusElement.innerHTML = badge("未配置", "muted");
    }
    var mode = feishu.mode === "http" ? "http" : "ws";
    (document.querySelectorAll('input[name="gw-mode"]') || []).forEach(function (input) {
      input.checked = input.value === mode;
    });
    var connection = feishu.connection || {};
    var details = byId("feishuDetails");
    if (details) {
      var rows = "";
      rows += kvRow("事件接收方式", mode === "ws" ? badge("长连接", "ok") : badge("HTTP 回调", "warn"));
      if (mode === "ws") {
        var link;
        if (connection.fatal) link = badge("已停止（配置错误）", "warn");
        else if (connection.connected) link = badge("已连接", "ok");
        else if (connection.mode === "off" || connection.mode === undefined)
          // Nothing is running: saying "连接中" here was the lie that made a
          // configured-but-not-restarted gateway look like a stuck connection.
          link = badge(feishu.configured === true ? "未启动（保存后需重启服务）" : "未启动（还没有配置）", "muted");
        else link = badge("连接中" + (connection.attempts ? "（第 " + connection.attempts + " 次）" : ""), "warn");
        rows += kvRow("连接状态", link + (connection.lastError ? ' <span class="muted small">' + escapeHtml(String(connection.lastError)) + "</span>" : ""));
      }
      rows += kvRow("API Base", '<span class="mono">' + escapeHtml(display(feishu.apiBase)) + "</span>");
      rows += kvRow("App ID", '<span class="mono">' + escapeHtml(display(feishu.appIdMasked)) + "</span>");
      rows += kvRow("App Secret", feishu.hasSecret ? badge("已设置", "ok") : badge("未设置", "muted"));
      rows += kvRow("Verification Token", mode === "ws" ? badge("长连接不需要", "muted") : feishu.hasVerificationToken ? badge("已设置", "ok") : badge("未设置", "muted"));
      rows += kvRow("Encrypt Key", feishu.hasEncryptKey ? badge("已设置", "ok") : badge("未设置（可选）", "muted"));
      details.innerHTML = rows;
    }
    var apiBaseInput = byId("gw-apiBase");
    if (apiBaseInput) apiBaseInput.value = feishu.apiBase || "";
    renderWechat(data.wechat || {});
  }

  function renderWechat(wechat) {
    var statusElement = byId("wechatStatus");
    if (statusElement) {
      if (wechat.willAnswer === true) statusElement.innerHTML = badge("已登录", "ok");
      else if (wechat.enabled === true) statusElement.innerHTML = badge("登录了但谁都不答", "warn");
      else statusElement.innerHTML = badge("未登录", "muted");
    }
    var fileElement = byId("wechatFile");
    if (fileElement && wechat.sessionFile) fileElement.textContent = wechat.sessionFile;
    var details = byId("wechatDetails");
    if (details) {
      var rows = "";
      rows += kvRow("登录状态", wechat.enabled === true ? badge("已登录", "ok") : badge("未登录", "muted"));
      rows += kvRow("本进程是否启用", wechat.loginConfigured === true ? badge("启用", "ok") : badge("未启用", "warn"));
      rows += kvRow("扫码的号", '<span class="mono">' + escapeHtml(display(wechat.ownerId)) + "</span>");
      rows += kvRow("机器人 ID", '<span class="mono">' + escapeHtml(display(wechat.botId)) + "</span>");
      rows += kvRow("服务地址", '<span class="mono">' + escapeHtml(display(wechat.baseUrl)) + "</span>");
      rows += kvRow("登录时间", escapeHtml(display(wechat.loginTime)));
      var allowed = Array.isArray(wechat.allowList) ? wechat.allowList : [];
      rows += kvRow("额外的白名单", allowed.length > 0 ? '<span class="mono">' + escapeHtml(allowed.join(", ")) + "</span>" : badge("无", "muted"));
      if (wechat.note) rows += kvRow("提示", '<span class="small">' + escapeHtml(String(wechat.note)) + "</span>");
      details.innerHTML = rows;
    }
    var loginBtn = byId("wechatLoginBtn");
    if (loginBtn) loginBtn.disabled = wechat.enabled === true;
    var logoutBtn = byId("wechatLogoutBtn");
    if (logoutBtn) logoutBtn.disabled = wechat.enabled !== true;
  }

  var wechatLoginPolling = false;
  var wechatLoginTimer = null;

  // The QR is fetched first and the scan is polled second, so both steps are
  // ordinary short requests: a single blocking call could only show the code
  // after the user had already scanned it, and it held the console's login lock
  // the whole time.
  function wechatLoginRequest(method, path) {
    return api(path, { method: method });
  }

  function showWechatQr(qr) {
    var image = byId("wechatQrImage");
    var loading = byId("wechatQrLoading");
    if (image) {
      if (qr && qr.image) {
        image.setAttribute("src", String(qr.image));
        image.hidden = false;
      } else {
        image.removeAttribute("src");
        image.hidden = true;
      }
    }
    if (loading) loading.hidden = true;
  }

  function setWechatLoginStatus(text) {
    var status = byId("wechatLoginStatus");
    if (status) status.textContent = text;
  }

  function pollWechatLogin() {
    if (!wechatLoginPolling) return;
    wechatLoginRequest("GET", "/admin/api/gateways/wechat/login/status").then(function (data) {
      if (!wechatLoginPolling) return;
      if (data && data.state === "confirmed") {
        wechatLoginPolling = false;
        closeWechatLogin();
        toast("微信登录成功，重启服务后生效", "success");
        showRestartBanner();
        loadGateways();
        return;
      }
      if (data && data.state === "expired") {
        showWechatQr(data.qr);
        setWechatLoginStatus("二维码已过期，已换一张，请重新扫描");
      }
      wechatLoginTimer = window.setTimeout(pollWechatLogin, 1200);
    }).catch(function (error) {
      if (!wechatLoginPolling) return;
      // 409 means the server already dropped the login (timeout, cancel, or a
      // restart): stopping the poll is the honest response, not retrying.
      wechatLoginPolling = false;
      closeWechatLogin();
      toast("微信登录失败：" + (error && error.message ? error.message : String(error)), "error");
    });
  }

  function openWechatLogin() {
    var backdrop = byId("wechatLogin");
    if (!backdrop) return;
    backdrop.hidden = false;
    var image = byId("wechatQrImage");
    var loading = byId("wechatQrLoading");
    if (image) { image.hidden = true; image.removeAttribute("src"); }
    if (loading) loading.hidden = false;
    setWechatLoginStatus("正在向微信申请二维码…");
    wechatLoginRequest("POST", "/admin/api/gateways/wechat/login").then(function (data) {
      showWechatQr(data && data.qr);
      setWechatLoginStatus("用手机微信扫描上面的二维码，并在手机上确认登录");
      wechatLoginPolling = true;
      wechatLoginTimer = window.setTimeout(pollWechatLogin, 1200);
    }).catch(function (error) {
      closeWechatLogin();
      toast("微信登录失败：" + (error && error.message ? error.message : String(error)), "error");
    });
  }

  function closeWechatLogin() {
    var wasPolling = wechatLoginPolling;
    wechatLoginPolling = false;
    if (wechatLoginTimer) {
      window.clearTimeout(wechatLoginTimer);
      wechatLoginTimer = null;
    }
    var backdrop = byId("wechatLogin");
    if (backdrop) backdrop.hidden = true;
    // Tell the server nobody is waiting, or the next click would be refused
    // because the abandoned login still holds the lock.
    if (wasPolling) wechatLoginRequest("POST", "/admin/api/gateways/wechat/login/cancel").catch(function () {});
  }

  function logoutWechat() {
    if (!window.confirm("确定退出微信登录吗？退出后微信消息将不再被处理，需要重新扫码。")) return;
    var button = byId("wechatLogoutBtn");
    setBusy(button, true, "退出中…");
    api("/admin/api/gateways/wechat/logout", { method: "POST" }).then(function () {
      setBusy(button, false);
      toast("已退出微信登录，重启服务后生效", "success");
      showRestartBanner();
      return loadGateways();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function saveGateway() {
    var feishu = {};
    var currentGateway = (state.gateways && state.gateways.feishu) || {};
    var modeInput = document.querySelector('input[name="gw-mode"]:checked');
    var mode = modeInput ? modeInput.value : "ws";
    if (mode !== (currentGateway.mode === "http" ? "http" : "ws")) feishu.mode = mode;
    var appId = valueOf("gw-appId").trim();
    var appSecret = valueOf("gw-appSecret").trim();
    var verificationToken = valueOf("gw-verificationToken").trim();
    var encryptKey = valueOf("gw-encryptKey").trim();
    var apiBase = valueOf("gw-apiBase").trim();
    if (appId) feishu.appId = appId;
    if (appSecret) feishu.appSecret = appSecret;
    if (verificationToken) feishu.verificationToken = verificationToken;
    if (encryptKey) feishu.encryptKey = encryptKey;
    if (apiBase) feishu.apiBase = apiBase;
    if (Object.keys(feishu).length === 0) {
      toast("没有需要保存的改动：留空字段表示保持不变", "error");
      return;
    }
    var button = byId("gatewaySaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/gateways/save", { method: "POST", body: { feishu: feishu } }).then(function (data) {
      setBusy(button, false);
      ["gw-appId", "gw-appSecret", "gw-verificationToken", "gw-encryptKey"].forEach(function (field) {
        var input = byId(field);
        if (input) input.value = "";
      });
      toast("网关配置已保存，需重启服务生效", "success");
      if (!data || data.restartRequired !== false) showRestartBanner();
      return loadGateways();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function clearGateway() {
    if (!window.confirm("确定清空飞书网关的全部配置（App ID、App Secret、Verification Token、Encrypt Key、API Base）吗？")) return;
    var button = byId("gatewayClearBtn");
    setBusy(button, true, "提交中…");
    var body = {
      feishu: {
        appId: "",
        appSecret: "",
        verificationToken: "",
        encryptKey: "",
        apiBase: ""
      }
    };
    api("/admin/api/gateways/save", { method: "POST", body: body }).then(function (data) {
      setBusy(button, false);
      toast("已清空飞书网关配置，需重启服务生效", "success");
      if (!data || data.restartRequired !== false) showRestartBanner();
      return loadGateways();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  /* ---------- 联网搜索 ---------- */

  /* ---------- 权限与审批 ---------- */

  function startApprovalPolling() {
    stopApprovalPolling();
    state.approvalsTimer = setInterval(function () {
      if (state.current !== "permissions" || !state.token) {
        stopApprovalPolling();
        return;
      }
      loadApprovals();
    }, 3000);
  }

  function stopApprovalPolling() {
    if (state.approvalsTimer) {
      clearInterval(state.approvalsTimer);
      state.approvalsTimer = null;
    }
  }

  /* ---------- MCP 服务 ---------- */

  /* ---------- 执行轨迹 ---------- */

  /**
   * One request's chain, drawn from the stream log.
   *
   * The server does the walking; the page only draws. Two things it must not do:
   * show raw arguments before the reader says they may (redaction is the
   * server's default, reveal=1 is the opt-in), and pretend a still-running call
   * is finished — the badge says which.
   */
  function loadTraces() {
    // The picker first: the list of recently bound chats is what makes "open the
    // Feishu conversation" a click instead of a hash somebody has to know.
    return api("/admin/api/traces").then(function (data) {
      state.traceChannels = (data && Array.isArray(data.channels)) ? data.channels : [];
      state.traceHistory = (data && Array.isArray(data.history)) ? data.history : [];
      renderTraceChannels();
      if (state.traceStreamId) return openTrace(state.traceStreamId);
      return undefined;
    }).catch(fail);
  }

  function renderTraceChannels() {
    var select = byId("traceChannel");
    if (!select) return;
    var groups = { feishu: [], wechat: [] };
    var seen = {};
    var push = function (channel, streamId, label, at) {
      if (channel !== "feishu" && channel !== "wechat") return;
      if (!streamId) return;
      var dedupe = channel + ":" + streamId;
      if (seen[dedupe]) return;
      seen[dedupe] = true;
      groups[channel].push({
        streamId: String(streamId),
        label: label || (channel === "feishu" ? "飞书" : "微信") + " " + String(streamId).slice(0, 8),
        at: Number(at) || 0
      });
    };
    // History first: those are the conversations this chat has ever been handed,
    // including the ones /new moved away from. Then the chats bound right now.
    var history = state.traceHistory || [];
    for (var i = 0; i < history.length; i += 1) {
      push(history[i].channel, history[i].streamId, history[i].label, history[i].at);
    }
    var channels = state.traceChannels || [];
    for (var j = 0; j < channels.length; j += 1) {
      push(channels[j].channel, channels[j].streamId, channels[j].label, channels[j].at);
    }
    var names = { feishu: "飞书", wechat: "微信" };
    var options = ['<option value="">从对话打开…</option>'];
    var total = 0;
    var order = ["feishu", "wechat"];
    for (var k = 0; k < order.length; k += 1) {
      var channel = order[k];
      var list = groups[channel];
      if (list.length === 0) continue;
      list.sort(function (left, right) { return right.at - left.at; });
      options.push('<optgroup label="' + names[channel] + '">');
      for (var m = 0; m < list.length; m += 1) {
        total += 1;
        options.push('<option value="' + escapeHtml(list[m].streamId) + '">' + escapeHtml(list[m].label) +
          " · " + escapeHtml(list[m].streamId) +
          (list[m].at ? " · " + escapeHtml(formatTime(list[m].at)) : "") + "</option>");
      }
      options.push("</optgroup>");
    }
    select.innerHTML = options.join("");
    if (total === 0) select.options[0].textContent = "还没有收到过对话";
  }

  /** One colour and lane per kind of event, shared by the axis and the list. */
  var TRACE_KIND = {
    user: { label: "用户", lane: 0 },
    trigger: { label: "触发器", lane: 0 },
    thinking: { label: "思考", lane: 1 },
    text: { label: "回复", lane: 1 },
    tool: { label: "工具", lane: 2 },
    compaction: { label: "压缩", lane: 2 }
  };

  /**
   * The whole stream on one axis: user marks on the top lane, thinking and
   * replies in the middle, tools and compactions at the bottom. Dragging
   * across it narrows the list below; clicking a block narrows to that block.
   */
  function renderTraceTimeline(trace) {
    var card = byId("traceTimelineCard");
    var track = byId("traceTimelineTrack");
    var labels = byId("traceTimelineLabels");
    if (!card || !track) return;
    var spans = (trace && Array.isArray(trace.timeline)) ? trace.timeline : [];
    if (spans.length === 0) {
      card.hidden = true;
      track.innerHTML = "";
      if (labels) labels.innerHTML = "";
      return;
    }
    var baseMin = Number(spans[0].start) || 0;
    var baseMax = Number(spans[0].end) || baseMin;
    for (var i = 1; i < spans.length; i += 1) {
      var start = Number(spans[i].start) || 0;
      var end = Number(spans[i].end) || start;
      if (start < baseMin) baseMin = start;
      if (end > baseMax) baseMax = end;
    }
    var pad = Math.max(60, Math.round((baseMax - baseMin) * 0.03));
    baseMin -= pad;
    baseMax += pad;
    if (baseMax - baseMin < 1000) baseMax = baseMin + 1000;
    state.traceBaseRange = { t0: baseMin, t1: baseMax };
    var view = state.traceZoom || state.traceBaseRange;
    state.traceRange = view;
    var min = view.t0;
    var max = view.t1;
    var html = [];
    for (var j = 0; j < spans.length; j += 1) {
      var span = spans[j];
      var spanStart = Number(span.start) || 0;
      var spanEnd = Number(span.end) || spanStart;
      if (spanEnd < min || spanStart > max) continue;
      var meta = TRACE_KIND[span.kind] || { label: span.kind || "事件", lane: 2 };
      var clippedStart = Math.max(spanStart, min);
      var clippedEnd = Math.min(Math.max(spanEnd, spanStart + 1), max);
      var left = ((clippedStart - min) / (max - min)) * 100;
      var width = ((clippedEnd - clippedStart) / (max - min)) * 100;
      var tip = meta.label + (span.label ? " · " + span.label : "") + " · " + formatTime(spanStart) +
        " → " + formatTime(spanEnd) + " · " + formatDuration(spanEnd - spanStart) +
        (span.chars ? " · " + span.chars + " 字" : "");
      html.push('<div class="tl-span tl-' + escapeHtml(span.kind || "tool") +
        (span.failed ? " is-failed" : "") +
        (spanEnd <= spanStart ? " tl-instant" : "") +
        " tl-lane-" + meta.lane + '" style="left:' + Math.max(0, Math.min(100, left)).toFixed(3) +
        "%;width:" + Math.max(Math.min(width, 100 - left), 0.15).toFixed(3) + '%"' +
        ' data-start="' + spanStart + '" data-end="' + spanEnd + '" title="' + escapeHtml(tip) + '"></div>');
    }
    html.push('<div class="trace-window" id="traceWindow" hidden></div>');
    track.innerHTML = html.join("");
    card.hidden = false;
    if (labels) {
      labels.innerHTML = "<span>" + escapeHtml(formatTime(min)) + "</span>" +
        "<span>" + escapeHtml(formatDuration(max - min)) + "</span>" +
        "<span>" + escapeHtml(formatTime(max)) + "</span>";
    }
    var tools = byId("traceWindowTools");
    var label = byId("traceWindowLabel");
    if (state.traceZoom) {
      if (label) label.textContent = "已缩放 · " + formatTime(min) + " → " + formatTime(max);
      if (tools) tools.hidden = false;
    } else if (tools) {
      tools.hidden = true;
    }
  }

  /** Where on the track a pointer event landed, as a 0..1 ratio. */
  function traceRatio(event) {
    var track = byId("traceTimelineTrack");
    if (!track) return 0;
    var rect = track.getBoundingClientRect();
    if (!rect.width) return 0;
    var ratio = (event.clientX - rect.left) / rect.width;
    return Math.min(1, Math.max(0, ratio));
  }

  function moveTraceWindow(leftRatio, rightRatio) {
    var win = byId("traceWindow");
    if (!win) return;
    var lo = Math.min(leftRatio, rightRatio);
    var hi = Math.max(leftRatio, rightRatio);
    win.hidden = false;
    win.style.left = (lo * 100).toFixed(3) + "%";
    win.style.width = ((hi - lo) * 100).toFixed(3) + "%";
  }

  function hideTraceWindowOverlay() {
    var win = byId("traceWindow");
    if (win) {
      win.hidden = true;
      win.style.width = "0";
    }
  }

  function hideTraceWindow() {
    hideTraceWindowOverlay();
    var tools = byId("traceWindowTools");
    if (tools) tools.hidden = true;
    clearTraceFilter();
  }

  /** Zoom the axis to [t0, t1] and keep only the events that overlap it. */
  function applyTraceWindow(t0, t1) {
    state.traceWindow = { t0: t0, t1: t1 };
    state.traceZoom = { t0: t0, t1: t1 };
    if (state.trace) renderTraceTimeline(state.trace);
    var tools = byId("traceWindowTools");
    var label = byId("traceWindowLabel");
    if (label) label.textContent = "已缩放 · " + formatTime(t0) + " → " + formatTime(t1);
    if (tools) tools.hidden = false;
    filterTraceBody();
  }

  function clearTraceFilter() {
    state.traceWindow = null;
    state.traceZoom = null;
    var nodes = document.querySelectorAll("#traceBody .trace-hidden");
    for (var i = 0; i < nodes.length; i += 1) nodes[i].classList.remove("trace-hidden");
    var spans = document.querySelectorAll("#traceTimelineTrack .tl-span");
    for (var j = 0; j < spans.length; j += 1) spans[j].classList.remove("is-dim");
    var tools = byId("traceWindowTools");
    if (tools) tools.hidden = true;
    var win = byId("traceWindow");
    if (win) {
      win.hidden = true;
      win.style.width = "0";
    }
    if (state.trace) renderTraceTimeline(state.trace);
  }

  function filterTraceBody() {
    var window_ = state.traceWindow;
    var nodes = document.querySelectorAll("#traceBody [data-t0]");
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var t0 = Number(node.getAttribute("data-t0"));
      var t1 = Number(node.getAttribute("data-t1"));
      if (!isFinite(t1)) t1 = t0;
      if (!isFinite(t0)) t0 = 0;
      var visible = window_ === null || (t1 >= window_.t0 && t0 <= window_.t1);
      node.classList.toggle("trace-hidden", !visible);
    }
    var spans = document.querySelectorAll("#traceTimelineTrack .tl-span");
    for (var j = 0; j < spans.length; j += 1) {
      var span = spans[j];
      var s0 = Number(span.getAttribute("data-start")) || 0;
      var s1 = Number(span.getAttribute("data-end")) || s0;
      var inRange = window_ === null || (s1 >= window_.t0 && s0 <= window_.t1);
      span.classList.toggle("is-dim", !inRange);
    }
  }

  // Which element in the list owns an event: the smallest range that contains
  // the middle of the span, so a tool lands on its call and not on the run card
  // that wraps it. Ranges missing an end are points (user messages, compactions).
  function traceElementForSpan(spanStart, spanEnd) {
    var body = byId("traceBody");
    if (!body) return null;
    var mid = spanEnd > spanStart ? (spanStart + spanEnd) / 2 : spanStart;
    var nodes = body.querySelectorAll("[data-t0]");
    var best = null;
    var bestWidth = Infinity;
    for (var i = 0; i < nodes.length; i += 1) {
      var t0 = Number(nodes[i].getAttribute("data-t0"));
      if (!isFinite(t0)) continue;
      var rawEnd = nodes[i].getAttribute("data-t1");
      var t1 = rawEnd === null ? t0 : Number(rawEnd);
      if (!isFinite(t1)) t1 = t0;
      if (t0 <= mid && mid <= Math.max(t0, t1)) {
        var width = Math.abs(Math.max(t0, t1) - t0);
        if (width <= bestWidth) {
          best = nodes[i];
          bestWidth = width;
        }
      }
    }
    return best;
  }

  function focusTraceSpan(span) {
    if (!span) return;
    var spanStart = Number(span.getAttribute("data-start"));
    if (!isFinite(spanStart)) return;
    var spanEnd = Number(span.getAttribute("data-end"));
    if (!isFinite(spanEnd)) spanEnd = spanStart;
    var target = traceElementForSpan(spanStart, spanEnd);
    if (!target) return;
    // Keep whatever zoom the person set: jumping inside it is the point.
    if (target.classList.contains("trace-hidden")) clearTraceFilter();
    if (target.scrollIntoView) {
      try { target.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (error) { target.scrollIntoView(); }
    }
    target.classList.remove("trace-jump");
    void target.offsetWidth;
    target.classList.add("trace-jump");
    window.setTimeout(function () { target.classList.remove("trace-jump"); }, 1900);
  }

  function bindTraceTimeline() {
    var track = byId("traceTimelineTrack");
    if (!track || track.dataset.bound === "1") return;
    track.dataset.bound = "1";
    var dragging = false;
    var startRatio = 0;
    var lastRatio = 0;
    var moved = false;
    var downSpan = null;

    function onDown(event) {
      if (!state.traceRange) return;
      if (event.button !== undefined && event.button !== 0) return;
      dragging = true;
      moved = false;
      downSpan = event.target && event.target.closest ? event.target.closest(".tl-span") : null;
      startRatio = traceRatio(event);
      lastRatio = startRatio;
      moveTraceWindow(startRatio, startRatio);
      if (track.setPointerCapture && event.pointerId !== undefined) {
        try { track.setPointerCapture(event.pointerId); } catch (error) { /* capture is best-effort */ }
      }
      event.preventDefault();
    }

    function onMove(event) {
      if (!dragging) return;
      lastRatio = traceRatio(event);
      if (Math.abs(lastRatio - startRatio) > 0.004) moved = true;
      moveTraceWindow(startRatio, lastRatio);
    }

    function onUp(event) {
      if (!dragging) return;
      dragging = false;
      lastRatio = traceRatio(event);
      var lo = Math.min(startRatio, lastRatio);
      var hi = Math.max(startRatio, lastRatio);
      if (moved && hi - lo > 0.004) {
        var range = state.traceRange;
        applyTraceWindow(range.t0 + lo * (range.t1 - range.t0), range.t0 + hi * (range.t1 - range.t0));
        return;
      }
      // A click, not a drag: jump to the block that event belongs to, or clear
      // on empty space. Filtering stays a drag-only gesture so a click never
      // leaves the list half-hidden behind the person's cursor.
      if (downSpan) {
        hideTraceWindowOverlay();
        focusTraceSpan(downSpan);
        return;
      }
      clearTraceFilter();
      var win = byId("traceWindow");
      if (win) {
        win.hidden = true;
        win.style.width = "0";
      }
    }

    track.addEventListener("pointerdown", onDown);
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
    track.addEventListener("pointercancel", function () {
      dragging = false;
      hideTraceWindow();
    });
    track.addEventListener("dblclick", function () {
      hideTraceWindow();
    });
  }

  function openTrace(streamId) {
    var id = String(streamId || "").trim();
    if (!id) return Promise.resolve();
    var url = "/admin/api/traces?streamId=" + encodeURIComponent(id);
    if (state.traceReveal) url += "&reveal=1";
    return api(url).then(function (data) {
      state.traceStreamId = id;
      state.trace = data || null;
      state.traceWindow = null;
      state.traceZoom = null;
      state.traceBaseRange = null;
      var input = byId("traceStream");
      if (input && document.activeElement !== input) input.value = id;
      renderTrace();
    }).catch(function (error) {
      state.trace = null;
      renderTrace();
      showTraceError(errorTextOf(error));
    });
  }

  function errorTextOf(error) {
    if (error && error.message) return error.message;
    return String(error || "打不开这个会话");
  }

  function showTraceError(text) {
    var banner = byId("traceErrorBanner");
    var node = byId("traceError");
    if (banner) banner.hidden = false;
    if (node) node.textContent = text;
  }

  function hideTraceError() {
    var banner = byId("traceErrorBanner");
    if (banner) banner.hidden = true;
  }

  /** Durations read better in words than in milliseconds once they pass a second. */
  function formatDuration(ms) {
    if (typeof ms !== "number" || isNaN(ms)) return "";
    if (ms < 1000) return ms + "ms";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
    var minutes = Math.floor(ms / 60000);
    var seconds = Math.round((ms % 60000) / 1000);
    return minutes + "m" + (seconds ? seconds + "s" : "");
  }

  function formatTime(ts) {
    if (!ts) return "—";
    var date = new Date(Number(ts));
    if (isNaN(date.getTime())) return "—";
    var pad = function (value) { return (value < 10 ? "0" : "") + value; };
    return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
  }

  function formatArgs(args) {
    if (args === undefined) return "";
    try { return JSON.stringify(args, null, 2); } catch (error) { return String(args); }
  }

  var TRACE_STATUS = {
    running: { text: "运行中", tone: "warn" },
    settled: { text: "完成", tone: "ok" },
    failed: { text: "失败", tone: "danger" },
    cancelled: { text: "已取消", tone: "muted" }
  };

  function renderTrace() {
    var result = byId("traceResult");
    var empty = byId("traceEmpty");
    var data = state.trace;
    hideTraceError();
    var maskNote = byId("traceMaskNote");
    if (maskNote) maskNote.textContent = (data && data.masked) ? "参数里的密钥已替换成 ***" : "显示的是原始参数";
    var revealBox = byId("traceReveal");
    if (revealBox) revealBox.checked = state.traceReveal === true;
    if (!data) {
      if (result) result.hidden = true;
      if (empty) empty.hidden = false;
      return;
    }
    if (result) result.hidden = false;
    if (empty) empty.hidden = true;

    var badge = byId("traceBadge");
    if (badge) {
      badge.textContent = (data.events || 0) + " 个事件";
      badge.className = "badge muted";
    }
    var title = byId("traceTitle");
    if (title) title.textContent = "会话 " + (data.streamId || "");
    var summary = byId("traceSummary");
    if (summary) summary.textContent = data.summaryLine || "";

    var body = byId("traceBody");
    if (!body) return;
    var blocks = [];
    var requests = Array.isArray(data.requests) ? data.requests : [];
    if (requests.length === 0 && (!data.background || data.background.length === 0)) {
      body.innerHTML = '<div class="card card-pad"><div class="empty">这个会话还没有任何运行记录。</div></div>';
      var emptyAxis = byId("traceTimelineCard");
      if (emptyAxis) emptyAxis.hidden = true;
      return;
    }
    for (var i = 0; i < requests.length; i += 1) blocks.push(renderTraceRequest(requests[i]));
    if (Array.isArray(data.background) && data.background.length > 0) {
      blocks.push(renderTraceBackground(data.background, requests.length));
    }
    if (Array.isArray(data.compactions) && data.compactions.length > 0) blocks.push(renderTraceCompactions(data.compactions));
    body.innerHTML = blocks.join("");
    renderTraceTimeline(data);
  }

  function renderTraceRequest(request) {
    var runs = Array.isArray(request.runs) ? request.runs : [];
    var requestStart = Number(request.at) || 0;
    var requestEnd = requestStart;
    for (var r = 0; r < runs.length; r += 1) {
      var runStart = Number(runs[r].startedAt) || 0;
      requestEnd = Math.max(requestEnd, runStart + (Number(runs[r].durationMs) || 0));
    }
    var html = ['<div class="card card-pad trace-user-card" data-t0="' + requestStart + '" data-t1="' + requestEnd + '">'];
    html.push('<div class="card-head"><div>');
    html.push('<div class="card-title">' + escapeHtml(request.text || "（空消息）") + "</div>");
    var meta = [formatTime(request.at), "#" + request.seq, runs.length + " 次运行"];
    if (request.steerOf) meta.push("补充进运行中");
    html.push('<div class="card-sub">' + escapeHtml(meta.join(" · ")) + "</div>");
    html.push("</div></div>");
    if (runs.length === 0) html.push('<div class="hint">这条消息没有引发运行（可能被合并进了后一条）。</div>');
    for (var i = 0; i < runs.length; i += 1) html.push(renderTraceRun(runs[i]));
    html.push("</div>");
    return html.join("");
  }

  function renderTraceBackground(runs, offset) {
    var html = ['<div class="card card-pad">'];
    html.push('<div class="card-head"><div><div class="card-title">后台运行</div>');
    html.push('<div class="card-sub">定时提醒、文件变化、webhook 之类不需要有人开口的运行。</div></div></div>');
    for (var i = 0; i < runs.length; i += 1) html.push(renderTraceRun(runs[i]));
    html.push("</div>");
    return html.join("");
  }

  function renderTraceCompactions(list) {
    var rows = [];
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i];
      rows.push('<div class="hint" data-t0="' + (Number(item.at) || 0) + '">' + escapeHtml(formatTime(item.at)) + " 压缩：丢掉 " + item.droppedMessages +
        " 条，保留 " + item.keptMessages + " 条，估算 " + item.beforeTokens + " → " + item.afterTokens + " tokens</div>");
    }
    return '<div class="card card-pad"><div class="card-head"><div><div class="card-title">上下文压缩</div>' +
      '<div class="card-sub">摘要替换掉的历史，会出现在下一轮的系统提示里。</div></div></div>' + rows.join("") + "</div>";
  }

  function renderTraceRun(run) {
    var status = TRACE_STATUS[run.status] || TRACE_STATUS.running;
    var html = ['<div class="trace-run">'];
    var meta = [formatTime(run.startedAt), run.mode === "background" ? "后台" : "前台"];
    if (run.durationMs !== undefined) meta.push(formatDuration(run.durationMs));
    meta.push((run.turns || []).length + " 轮");
    html.push('<div class="trace-run-head"><span class="badge ' + status.tone + '">' + status.text + "</span>" +
      '<span class="mono small">' + escapeHtml(run.runId || "") + "</span>" +
      '<span class="hint">' + escapeHtml(meta.join(" · ")) + "</span></div>");
    if (run.error) html.push('<div class="banner danger"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg><span>' + escapeHtml(run.error) + "</span></div>");
    if (typeof run.systemPrompt === "string" && run.systemPrompt !== "") {
      html.push('<details class="trace-prompt"><summary>提示词 · 系统 ' + String(run.systemPrompt.length) + " 字</summary>" +
        '<pre class="mono small pre-block">' + escapeHtml(run.systemPrompt) + "</pre></details>");
    }
    var turns = Array.isArray(run.turns) ? run.turns : [];
    for (var i = 0; i < turns.length; i += 1) html.push(renderTraceTurn(turns[i], i + 1));
    html.push("</div>");
    return html.join("");
  }

  function renderTraceTurn(turn, index) {
    var turnStart = Number(turn.startedAt) || 0;
    var turnEnd = turnStart + (Number(turn.durationMs) || 0);
    var html = ['<div class="trace-turn" data-t0="' + turnStart + '" data-t1="' + turnEnd + '">'];
    var meta = ["第 " + index + " 轮", formatTime(turn.startedAt)];
    if (turn.durationMs !== undefined) meta.push(formatDuration(turn.durationMs));
    if (turn.usage) meta.push("in " + turn.usage.input + " / out " + turn.usage.output);
    if (turn.retries) meta.push("重试 " + turn.retries + " 次");
    html.push('<div class="trace-turn-head">' + escapeHtml(meta.join(" · ")) + "</div>");
    if (turn.thinking) {
      html.push('<details class="trace-think"><summary>思考 · ' + String(turn.thinking.length) + " 字</summary>" +
        '<div class="trace-think-body">' + escapeHtml(turn.thinking) + "</div></details>");
    }
    if (turn.text) html.push('<div class="trace-text">' + escapeHtml(turn.text) + "</div>");
    if (turn.failed && turn.errorMessage) html.push('<div class="hint danger">' + escapeHtml(turn.errorMessage) + "</div>");
    var tools = Array.isArray(turn.tools) ? turn.tools : [];
    if (tools.length > 0) {
      html.push('<div class="trace-tools">');
      for (var i = 0; i < tools.length; i += 1) html.push(renderTraceTool(tools[i]));
      html.push("</div>");
    }
    html.push("</div>");
    return html.join("");
  }

  function renderTraceTool(tool) {
    var tone = tool.status === "failed" ? "danger" : tool.status === "running" ? "warn" : "ok";
    var label = tool.status === "failed" ? "失败" : tool.status === "running" ? "运行中" : "完成";
    var head = tool.title || tool.name;
    var toolStart = Number(tool.startedAt) || 0;
    var toolEnd = toolStart + (Number(tool.durationMs) || 0);
    var html = ['<details class="trace-tool' + (tool.status === "failed" ? " is-failed" : "") + '" data-t0="' + toolStart + '" data-t1="' + toolEnd + '">'];
    html.push("<summary>" +
      '<span class="badge ' + tone + '">' + label + "</span> " +
      '<span class="mono small">' + escapeHtml(head || "") + "</span>" +
      (tool.kind ? ' <span class="hint">' + escapeHtml(tool.kind) + "</span>" : "") +
      ' <span class="hint">' + escapeHtml(formatTime(tool.startedAt)) +
      (tool.durationMs !== undefined ? " · " + formatDuration(tool.durationMs) : "") + "</span>" +
      "</summary>");
    if (tool.args !== undefined) {
      html.push('<div class="trace-label">参数</div><pre class="mono small pre-block">' + escapeHtml(formatArgs(tool.args)) + "</pre>");
    }
    if (tool.output !== undefined) {
      html.push('<div class="trace-label">' + (tool.error ? "错误" : "结果") + '</div><pre class="mono small pre-block">' + escapeHtml(tool.output) + "</pre>");
    }
    if (tool.details !== undefined) {
      html.push('<div class="trace-label">详情</div><pre class="mono small pre-block">' + escapeHtml(formatArgs(tool.details)) + "</pre>");
    }
    if (tool.updates > 0) html.push('<div class="hint">过程中有 ' + tool.updates + " 次进度更新</div>");
    html.push("</details>");
    return html.join("");
  }

  function loadSkills() {
    return api("/admin/api/skills").then(function (data) {
      state.skills = data || {};
      renderSkills();
      // Keep the detail pane in step: a skill edited elsewhere may have changed.
      if (state.skillDetail) showSkill(state.skillDetail);
    }).catch(fail);
  }

  function renderSkills() {
    var data = state.skills || {};
    var dirNode = byId("skillDir");
    if (dirNode && data.dir) dirNode.textContent = data.dir;
    var skills = Array.isArray(data.skills) ? data.skills : [];
    var problems = Array.isArray(data.problems) ? data.problems : [];
    var banner = byId("skillProblemBanner");
    var problemsNode = byId("skillProblems");
    if (banner) banner.hidden = problems.length === 0;
    if (problemsNode) problemsNode.textContent = problems.join("　");
    var badge = byId("skillBadge");
    if (badge) {
      badge.textContent = skills.length === 0 ? "还没有技能" : skills.length + " 个";
      badge.className = "badge " + (skills.length === 0 ? "muted" : "ok");
    }

    var list = byId("skillList");
    if (!list) return;
    if (skills.length === 0) {
      list.innerHTML = '<div class="empty">还没有技能。点右上角「新增技能」，或者直接把一个目录放进技能文件夹。</div>';
      return;
    }
    list.innerHTML = skills.map(function (skill) {
      var size = skill.bodyBytes ? Math.max(1, Math.round(skill.bodyBytes / 1024)) + " KB" : "空";
      var files = Array.isArray(skill.files) && skill.files.length > 0 ? " · " + skill.files.length + " 个附件" : "";
      var declared = skill.declaredName ? ' <span class="badge warn">目录名与内部 name 不一致</span>' : "";
      return '<div class="mcp-row skill-row" data-skill="' + escapeAttr(skill.name) + '">' +
        '<div class="mcp-main">' +
        '<div class="row"><span class="skill-name mono">' + escapeHtml(skill.name) + '</span>' + declared +
        '<span class="badge muted">' + escapeHtml(size + files) + '</span></div>' +
        '<div class="skill-desc small">' + escapeHtml(skill.description || "") + '</div>' +
        '</div>' +
        '<div class="mcp-actions"><button type="button" class="btn ghost small" data-skill-view="' + escapeAttr(skill.name) + '">查看</button></div>' +
        '</div>';
    }).join("");
  }

  function showSkill(name) {
    var data = state.skills || {};
    var skills = Array.isArray(data.skills) ? data.skills : [];
    var skill = null;
    for (var i = 0; i < skills.length; i++) {
      if (skills[i] && skills[i].name === name) skill = skills[i];
    }
    if (!skill) {
      state.skillDetail = null;
      var gone = byId("skillDetailCard");
      if (gone) gone.hidden = true;
      return;
    }
    state.skillDetail = name;
    var card = byId("skillDetailCard");
    if (card) card.hidden = false;
    var title = byId("skillDetailName");
    if (title) title.textContent = skill.name;
    var meta = byId("skillDetailMeta");
    if (meta) {
      var bits = [skill.dir];
      if (skill.declaredName) bits.push("内部 name: " + skill.declaredName + "（以目录名为准）");
      meta.textContent = bits.join(" · ");
    }
    // The body is not part of the list payload: it is fetched on demand, the same
    // two-step the model goes through — the list is the catalog, this is the skill.
    var body = byId("skillDetailBody");
    if (body) body.textContent = "读取中…";
    api("/admin/api/skills/body?name=" + encodeURIComponent(name)).then(function (detail) {
      if (state.skillDetail !== name) return;
      if (body) body.textContent = (detail && detail.body) || "（正文是空的）";
      var files = byId("skillDetailFiles");
      if (files) {
        var list = detail && Array.isArray(detail.files) ? detail.files : [];
        files.hidden = list.length === 0;
        files.textContent = list.length === 0 ? "" : "附带文件：" + list.join("、");
      }
    }).catch(function (error) {
      if (body) body.textContent = "读不了这个技能：" + (error && error.message ? error.message : String(error));
    });
  }

  function fillSkillForm(skill) {
    var name = byId("skillName");
    var description = byId("skillDescription");
    var body = byId("skillBody");
    if (name) { name.value = skill ? skill.name : ""; name.disabled = !!(skill && skill.name); }
    if (description) description.value = skill ? skill.description || "" : "";
    if (body) body.value = skill ? skill.body || "" : "";
    state.editingSkill = skill ? skill.name : "";
    var title = byId("skillFormTitle");
    if (title) title.textContent = skill ? "编辑 " + skill.name : "新增技能";
    var save = byId("skillSaveBtn");
    if (save) save.textContent = skill ? "保存并立即生效" : "保存并立即生效";
  }

  function resetSkillForm() {
    fillSkillForm(null);
  }

  function editSkill(name) {
    var data = state.skills || {};
    var skills = Array.isArray(data.skills) ? data.skills : [];
    var skill = null;
    for (var i = 0; i < skills.length; i++) {
      if (skills[i] && skills[i].name === name) skill = skills[i];
    }
    if (!skill) return;
    api("/admin/api/skills/body?name=" + encodeURIComponent(name)).then(function (detail) {
      fillSkillForm({ name: name, description: skill.description, body: detail && detail.body ? detail.body : "" });
      var form = byId("skillFormCard");
      if (form && form.scrollIntoView) form.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }).catch(fail);
  }

  function saveSkillForm(event) {
    if (event) event.preventDefault();
    var name = String((byId("skillName") || {}).value || "").trim();
    var description = String((byId("skillDescription") || {}).value || "").trim();
    var body = String((byId("skillBody") || {}).value || "");
    if (name === "") {
      toast("先给技能起个名字", "warn");
      return;
    }
    if (description === "") {
      toast("写一句「什么时候用它」，模型就靠这句判断要不要打开", "warn");
      return;
    }
    if (body.trim() === "") {
      toast("正文还是空的", "warn");
      return;
    }
    var button = byId("skillSaveBtn");
    if (button) button.disabled = true;
    api("/admin/api/skills/save", { method: "POST", body: { action: "save", name: name, description: description, body: body } })
      .then(function (data) {
        if (data && data.ok === false) {
          toast(data.error || "保存失败", "warn");
          return;
        }
        toast("已生效：" + name + "，下一条消息就能用", "ok");
        state.skills = data || {};
        renderSkills();
        resetSkillForm();
        showSkill(name);
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function removeSkill(name) {
    if (typeof window !== "undefined" && window.confirm("删除技能 " + name + "？整个文件夹都会删掉，包括里面的附件。") === false) return;
    api("/admin/api/skills/save", { method: "POST", body: { action: "delete", name: name } }).then(function (data) {
      if (data && data.ok === false) {
        toast(data.error || "删除失败", "warn");
        return;
      }
      toast("已删除 " + name, "ok");
      if (state.skillDetail === name) {
        state.skillDetail = null;
        var card = byId("skillDetailCard");
        if (card) card.hidden = true;
      }
      state.skills = data || {};
      renderSkills();
    }).catch(fail);
  }

  function onSkillListClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var view = target.closest("[data-skill-view]");
    if (view) {
      showSkill(view.getAttribute("data-skill-view"));
      return;
    }
    var row = target.closest("[data-skill]");
    if (row) showSkill(row.getAttribute("data-skill"));
  }

  /* ---------- 记忆 ---------- */

  function loadMemory() {
    return api("/admin/api/memory").then(function (data) {
      state.memory = data || {};
      renderMemory();
    }).catch(fail);
  }

  function renderMemory() {
    var data = state.memory || {};
    var facts = Array.isArray(data.facts) ? data.facts : [];
    var problems = Array.isArray(data.problems) ? data.problems : [];
    var profileFile = byId("memoryProfileFile");
    if (profileFile && data.profileFile) profileFile.textContent = data.profileFile;
    var profile = byId("memoryProfile");
    if (profile) profile.value = data.profile || "";
    var banner = byId("memoryProblemBanner");
    var problemNode = byId("memoryProblems");
    if (banner) banner.hidden = problems.length === 0;
    if (problemNode) problemNode.textContent = problems.join("　");
    var badge = byId("memoryBadge");
    if (badge) {
      var pinnedCount = facts.filter(function (fact) { return fact && fact.pinned; }).length;
      badge.textContent = facts.length === 0 ? "还没有记忆" : facts.length + " 条 · 长期 " + pinnedCount;
      badge.className = "badge " + (facts.length === 0 ? "muted" : "ok");
    }
    var list = byId("memoryList");
    if (!list) return;
    if (facts.length === 0) {
      list.innerHTML = '<div class="empty">还没有记住任何事。点右上角「新增记忆」，或者在聊天里直接说「记住……」。</div>';
      return;
    }
    var sorted = facts.slice().sort(function (left, right) {
      if (!!left.pinned !== !!right.pinned) return left.pinned ? -1 : 1;
      return (right.updatedAt || 0) - (left.updatedAt || 0);
    });
    list.innerHTML = sorted.map(function (fact) {
      var tags = Array.isArray(fact.tags) && fact.tags.length > 0
        ? '<span class="badge muted">' + escapeHtml(fact.tags.join(" · ")) + "</span>"
        : "";
      var pinned = fact.pinned ? '<span class="badge ok">长期</span>' : "";
      var when = fact.updatedAt ? new Date(fact.updatedAt).toLocaleString() : "";
      return '<div class="mcp-row" data-memory="' + escapeAttr(fact.id) + '">' +
        '<div class="mcp-main">' +
        '<div class="row"><span class="mono small">' + escapeHtml(fact.id) + "</span>" + pinned + tags +
        '<span class="badge muted">' + escapeHtml(when) + "</span></div>" +
        '<div class="skill-desc small">' + escapeHtml(fact.text || "") + "</div>" +
        "</div>" +
        '<div class="mcp-actions">' +
        '<button type="button" class="btn ghost small" data-memory-edit="' + escapeAttr(fact.id) + '">编辑</button>' +
        '<button type="button" class="btn ghost small" data-memory-pin="' + escapeAttr(fact.id) + '" data-memory-pinned="' + (fact.pinned ? "1" : "0") + '">' + (fact.pinned ? "取消长期" : "设为长期") + "</button>" +
        '<button type="button" class="btn ghost small" data-memory-delete="' + escapeAttr(fact.id) + '">删除</button>' +
        "</div></div>";
    }).join("");
  }

  function resetMemoryForm() {
    state.editingMemory = "";
    var text = byId("memoryText");
    var tags = byId("memoryTags");
    var pinned = byId("memoryPinned");
    if (text) text.value = "";
    if (tags) tags.value = "";
    if (pinned) pinned.checked = false;
    var title = byId("memoryFormTitle");
    if (title) title.textContent = "新增记忆";
    var save = byId("memorySaveBtn");
    if (save) save.textContent = "保存并立即生效";
  }

  function editMemoryFact(id) {
    var data = state.memory || {};
    var facts = Array.isArray(data.facts) ? data.facts : [];
    var fact = null;
    for (var i = 0; i < facts.length; i += 1) {
      if (facts[i] && facts[i].id === id) fact = facts[i];
    }
    if (!fact) return;
    state.editingMemory = id;
    var text = byId("memoryText");
    var tags = byId("memoryTags");
    var pinned = byId("memoryPinned");
    if (text) text.value = fact.text || "";
    if (tags) tags.value = Array.isArray(fact.tags) ? fact.tags.join(", ") : "";
    if (pinned) pinned.checked = !!fact.pinned;
    var title = byId("memoryFormTitle");
    if (title) title.textContent = "编辑 " + id;
    var save = byId("memorySaveBtn");
    if (save) save.textContent = "保存修改";
    var card = byId("memoryFormCard");
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (text) text.focus();
  }

  function saveMemoryProfile() {
    var profile = byId("memoryProfile");
    var button = byId("memoryProfileSave");
    if (button) button.disabled = true;
    api("/admin/api/memory/save", { method: "POST", body: { action: "profile", profile: profile ? profile.value : "" } })
      .then(function (data) {
        if (data && data.ok === false) {
          toast(data.error || "保存失败", "warn");
          return;
        }
        state.memory = data || {};
        renderMemory();
        toast("画像已保存，下一条消息生效", "ok");
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function saveMemoryForm(event) {
    if (event) event.preventDefault();
    var text = String((byId("memoryText") || {}).value || "").trim();
    if (text === "") {
      toast("先写要记住的内容", "warn");
      return;
    }
    var tags = String((byId("memoryTags") || {}).value || "").split(/[,，、]/).map(function (tag) {
      return tag.trim();
    }).filter(function (tag) { return tag !== ""; });
    var pinned = !!(byId("memoryPinned") || {}).checked;
    var button = byId("memorySaveBtn");
    if (button) button.disabled = true;
    var body = { action: "save", text: text, tags: tags, pinned: pinned };
    if (state.editingMemory) body.id = state.editingMemory;
    api("/admin/api/memory/save", { method: "POST", body: body })
      .then(function (data) {
        if (data && data.ok === false) {
          toast(data.error || "保存失败", "warn");
          return;
        }
        state.memory = data || {};
        renderMemory();
        resetMemoryForm();
        toast("已保存，下一条消息生效", "ok");
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function deleteMemoryFact(id) {
    if (typeof window !== "undefined" && window.confirm("删除记忆 " + id + "？删除后模型就不会再自动带上它。") === false) return;
    api("/admin/api/memory/save", { method: "POST", body: { action: "delete", id: id } }).then(function (data) {
      if (data && data.ok === false) {
        toast(data.error || "删除失败", "warn");
        return;
      }
      state.memory = data || {};
      renderMemory();
      toast("已删除 " + id, "ok");
    }).catch(fail);
  }

  function toggleMemoryPin(id, pinned) {
    api("/admin/api/memory/save", { method: "POST", body: { action: "pin", id: id, pinned: !pinned } }).then(function (data) {
      if (data && data.ok === false) {
        toast(data.error || "修改失败", "warn");
        return;
      }
      state.memory = data || {};
      renderMemory();
      toast(pinned ? "已取消长期" : "已设为长期", "ok");
    }).catch(fail);
  }

  function onMemoryListClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var edit = target.closest("[data-memory-edit]");
    if (edit) {
      editMemoryFact(edit.getAttribute("data-memory-edit"));
      return;
    }
    var pin = target.closest("[data-memory-pin]");
    if (pin) {
      toggleMemoryPin(pin.getAttribute("data-memory-pin"), pin.getAttribute("data-memory-pinned") === "1");
      return;
    }
    var remove = target.closest("[data-memory-delete]");
    if (remove) deleteMemoryFact(remove.getAttribute("data-memory-delete"));
  }

  /* ---------- 扩展 ---------- */

  var PI_STATUS = {
    loaded: { label: "已加载", kind: "ok" },
    failed: { label: "加载失败", kind: "danger" },
    disabled: { label: "已停用", kind: "muted" },
    external: { label: "未托管", kind: "info" }
  };

  var PI_SOURCE = { steve: "管理目录", path: "附加路径", pi: "~/.pi" };

  function piStatusOf(entry) {
    if (entry.source === "pi") return PI_STATUS.external;
    return PI_STATUS[entry.status] || { label: String(entry.status || "未知"), kind: "muted" };
  }

  function summarizePi(entry) {
    var parts = [];
    if (entry.tools && entry.tools.length) parts.push("工具 " + entry.tools.join(", "));
    if (entry.commands && entry.commands.length) parts.push("命令 " + entry.commands.join(", "));
    if (entry.hooks && entry.hooks.length) parts.push("钩子 " + entry.hooks.join(", "));
    if (entry.unsupported && entry.unsupported.length) parts.push("未生效 " + entry.unsupported.join(", "));
    if (entry.bytes) parts.push(formatBytes(entry.bytes));
    if (entry.status === "failed" && entry.error) parts.push("错误：" + entry.error);
    return parts.join(" · ") || "没有注册任何工具或命令";
  }

  function loadPi() {
    return api("/admin/api/extensions").then(function (data) {
      state.pi = data || {};
      renderPi();
      if (state.piDetail) showPi(state.piDetail);
    }).catch(fail);
  }

  function renderPi() {
    var data = state.pi || {};
    var dirNode = byId("piDir");
    if (dirNode && data.dir) dirNode.textContent = data.dir;
    var entries = Array.isArray(data.extensions) ? data.extensions : [];
    var problems = [];
    var loaded = 0;
    var failed = 0;
    for (var index = 0; index < entries.length; index++) {
      if (entries[index].status === "loaded") loaded++;
      if (entries[index].status === "failed") {
        failed++;
        if (entries[index].error) problems.push(entries[index].name + "：" + entries[index].error);
      }
    }
    var banner = byId("piProblemBanner");
    if (banner) banner.hidden = problems.length === 0;
    var problemsNode = byId("piProblems");
    if (problemsNode) problemsNode.textContent = problems.join("　");

    var badgeNode = byId("piBadge");
    if (badgeNode) {
      if (data.unavailable) {
        badgeNode.textContent = "当前入口不管理扩展";
        badgeNode.className = "badge muted";
      } else {
        badgeNode.textContent = entries.length === 0 ? "还没有扩展" : loaded + " 个已加载" + (failed ? " · " + failed + " 个失败" : "");
        badgeNode.className = "badge " + (failed ? "warn" : (entries.length === 0 ? "muted" : "ok"));
      }
    }

    var list = byId("piList");
    if (!list) return;
    if (data.unavailable) {
      list.innerHTML = '<div class="empty">' + escapeHtml(String(data.unavailable)) + "</div>";
      return;
    }
    if (entries.length === 0) {
      list.innerHTML = '<div class="empty">还没有扩展。把 .mjs / .js / .ts / .mts 文件放进管理目录，或者点右上角「导入扩展」粘贴源码。</div>';
      return;
    }
    list.innerHTML = entries.map(function (entry) {
      var status = piStatusOf(entry);
      var counts = [];
      if (entry.tools && entry.tools.length) counts.push(entry.tools.length + " 个工具");
      if (entry.commands && entry.commands.length) counts.push(entry.commands.length + " 个命令");
      if (entry.hooks && entry.hooks.length) counts.push(entry.hooks.join(" / "));
      var actions = '<button type="button" class="btn ghost small" data-pi-view="' + escapeAttr(entry.name) + '">查看</button>';
      if (entry.source === "steve" || entry.source === "npm") {
        actions += '<button type="button" class="btn ghost small" data-pi-toggle="' + escapeAttr(entry.name) + '" data-pi-enabled="' + (entry.enabled ? "1" : "0") + '">' + (entry.enabled ? "停用" : "启用") + "</button>";
      }
      var detail = entry.error ? entry.error : entry.file + (entry.bytes ? " · " + formatBytes(entry.bytes) : "");
      return '<div class="mcp-row skill-row" data-pi="' + escapeAttr(entry.name) + '">' +
        '<div class="mcp-main">' +
        '<div class="row"><span class="skill-name mono">' + escapeHtml(entry.name) + "</span>" +
        '<span class="badge ' + status.kind + '">' + escapeHtml(status.label) + "</span>" +
        '<span class="badge muted">' + escapeHtml(PI_SOURCE[entry.source] || entry.source) + "</span>" +
        (entry.version ? '<span class="badge muted">v' + escapeHtml(entry.version) + "</span>" : "") +
        (counts.length ? '<span class="badge muted">' + escapeHtml(counts.join(" · ")) + "</span>" : "") +
        "</div>" +
        '<div class="skill-desc small">' + escapeHtml(detail) + "</div>" +
        "</div>" +
        '<div class="mcp-actions">' + actions + "</div>" +
        "</div>";
    }).join("");
  }

  function showPi(name) {
    var data = state.pi || {};
    var entries = Array.isArray(data.extensions) ? data.extensions : [];
    var entry = null;
    for (var index = 0; index < entries.length; index++) {
      if (entries[index].name === name) entry = entries[index];
    }
    if (!entry) return;
    state.piDetail = name;
    state.piDetailData = entry;
    var card = byId("piDetailCard");
    if (card) card.hidden = false;
    var nameNode = byId("piDetailName");
    if (nameNode) nameNode.textContent = name;
    var metaNode = byId("piDetailMeta");
    if (metaNode) metaNode.textContent = entry.file + (entry.version ? " · v" + entry.version : "");
    var summaryNode = byId("piDetailSummary");
    if (summaryNode) summaryNode.textContent = summarizePi(entry);
    var managed = entry.source === "steve" || entry.source === "npm";
    var toggleBtn = byId("piDetailToggleBtn");
    if (toggleBtn) {
      toggleBtn.hidden = !managed;
      toggleBtn.textContent = entry.enabled ? "停用" : "启用";
    }
    var deleteBtn = byId("piDetailDeleteBtn");
    if (deleteBtn) {
      deleteBtn.hidden = !managed;
      deleteBtn.textContent = entry.source === "npm" ? "卸载包" : "删除";
    }
    var adoptBtn = byId("piDetailAdoptBtn");
    if (adoptBtn) adoptBtn.hidden = entry.source !== "pi";
    var body = byId("piDetailBody");
    if (body) body.textContent = "加载中…";
    return api("/admin/api/extensions/source?name=" + encodeURIComponent(name)).then(function (detail) {
      if (state.piDetail !== name) return;
      if (!detail || detail.ok === false) {
        if (body) body.textContent = (detail && detail.error) || "读不到源码";
        return;
      }
      if (body) body.textContent = detail.content || "";
      if (summaryNode) {
        if (entry.source === "pi") summaryNode.textContent = summarizePi(entry) + " · 只读：可以「导入并管理」复制到管理目录";
        else if (entry.source === "path") summaryNode.textContent = summarizePi(entry) + " · 来自附加路径，只读，启停不改文件";
        else if (entry.source === "npm") summaryNode.textContent = summarizePi(entry) + " · npm 包，可停用或卸载";
        else summaryNode.textContent = summarizePi(entry) + " · 导入同名文件会覆盖它";
      }
    }).catch(function (error) {
      if (body) body.textContent = error && error.message ? error.message : String(error);
    });
  }

  function setPiEnabled(name, enabled) {
    api("/admin/api/extensions/save", { method: "POST", body: { action: "toggle", name: name, enabled: enabled } })
      .then(function (data) {
        if (!data || data.ok === false) {
          toast((data && data.error) || "操作失败", "warn");
          return;
        }
        toast(enabled ? "已启用 " + name : "已停用 " + name, "ok");
        state.pi = data;
        renderPi();
        if (state.piDetail) showPi(state.piDetail);
      }).catch(fail);
  }

  function removePi(name) {
    var entry = state.piDetailData;
    var question = entry && entry.source === "npm" ? "卸载 npm 包 " + name + "？包目录会从管理目录删除，立即卸载。" : "删除扩展 " + name + "？文件会从管理目录移除，立即卸载。";
    if (typeof window !== "undefined" && window.confirm(question) === false) return;
    api("/admin/api/extensions/save", { method: "POST", body: { action: "delete", name: name } }).then(function (data) {
      if (!data || data.ok === false) {
        toast((data && data.error) || "删除失败", "warn");
        return;
      }
      toast("已删除 " + name, "ok");
      if (state.piDetail === name) {
        state.piDetail = null;
        state.piDetailData = null;
        var card = byId("piDetailCard");
        if (card) card.hidden = true;
      }
      state.pi = data;
      renderPi();
    }).catch(fail);
  }

  function resetPiImportForm() {
    var fileNode = byId("piFileName");
    if (fileNode) fileNode.value = "";
    var sourceNode = byId("piFileSource");
    if (sourceNode) sourceNode.value = "";
  }

  function focusPiImport() {
    var card = byId("piImportCard");
    if (card && card.scrollIntoView) card.scrollIntoView({ behavior: "smooth", block: "start" });
    var fileNode = byId("piFileName");
    if (fileNode) fileNode.focus();
  }

  function adoptPi() {
    var body = byId("piDetailBody");
    var content = body ? body.textContent : "";
    if (!state.piDetail || !content || content === "加载中…") {
      toast("源码还没读到，稍等一下再试", "warn");
      return;
    }
    var fileNode = byId("piFileName");
    if (fileNode) fileNode.value = state.piDetail;
    var sourceNode = byId("piFileSource");
    if (sourceNode) sourceNode.value = content;
    focusPiImport();
    toast("已填入导入表单，确认后点「导入并加载」", "ok");
  }

  function importPi(event) {
    if (event && event.preventDefault) event.preventDefault();
    var fileNode = byId("piFileName");
    var sourceNode = byId("piFileSource");
    var button = byId("piImportBtn");
    var filename = fileNode ? String(fileNode.value || "").trim() : "";
    var source = sourceNode ? String(sourceNode.value || "") : "";
    if (!filename) {
      toast("先给扩展起个文件名", "warn");
      return;
    }
    if (!source.trim()) {
      toast("源码还是空的", "warn");
      return;
    }
    if (button) button.disabled = true;
    api("/admin/api/extensions/save", { method: "POST", body: { action: "import", filename: filename, source: source } })
      .then(function (data) {
        if (!data || data.ok === false) {
          toast((data && data.error) || "导入失败", "warn");
          return;
        }
        toast("已导入 " + filename + "，立即生效", "ok");
        state.pi = data;
        renderPi();
        resetPiImportForm();
        showPi(filename);
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function installPi(event) {
    if (event && event.preventDefault) event.preventDefault();
    var specNode = byId("piSpec");
    var button = byId("piInstallBtn");
    var spec = specNode ? String(specNode.value || "").trim() : "";
    if (!spec) {
      toast("先填要安装的 npm 包名", "warn");
      return;
    }
    if (button) button.disabled = true;
    toast("正在安装 " + spec + "，装完会自动加载…", "info");
    api("/admin/api/extensions/save", { method: "POST", body: { action: "install", spec: spec } })
      .then(function (data) {
        if (!data || data.ok === false) {
          toast((data && data.error) || "安装失败", "warn");
          return;
        }
        var base = spec;
        if (spec.charAt(0) === "@") {
          var parts = spec.split("@");
          base = "@" + parts[1];
        } else {
          base = spec.split("@")[0];
        }
        var entries = data.extensions && Array.isArray(data.extensions) ? data.extensions : [];
        var installed = null;
        for (var index = 0; index < entries.length; index++) {
          if (entries[index].name === base || entries[index].packageName === base) installed = entries[index];
        }
        state.pi = data;
        renderPi();
        if (specNode) specNode.value = "";
        if (installed) {
          toast("已安装并加载 " + installed.name, "ok");
          showPi(installed.name);
        } else {
          toast("已安装 " + base, "ok");
        }
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function onPiListClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var toggle = target.closest("[data-pi-toggle]");
    if (toggle) {
      var name = toggle.getAttribute("data-pi-toggle");
      var currentlyEnabled = toggle.getAttribute("data-pi-enabled") === "1";
      setPiEnabled(name, !currentlyEnabled);
      return;
    }
    var view = target.closest("[data-pi-view]");
    if (view) {
      showPi(view.getAttribute("data-pi-view"));
      return;
    }
    var row = target.closest("[data-pi]");
    if (row) showPi(row.getAttribute("data-pi"));
  }

  /* ---------- 会话绑定 ---------- */

  function sessionChannelName(channel) {
    return channel === "feishu" ? "飞书" : "微信";
  }

  function sessionWhen(ts) {
    if (!ts) return "—";
    var date = new Date(Number(ts));
    if (isNaN(date.getTime())) return "—";
    var pad = function (value) { return (value < 10 ? "0" : "") + value; };
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function renderSessionStreamOptions(streams) {
    var out = "";
    for (var index = 0; index < streams.length; index += 1) {
      var stream = streams[index];
      out += '<option value="' + escapeAttr(stream.streamId) + '">' + escapeHtml((stream.title || "未命名") + " · " + stream.streamId) + "</option>";
    }
    return out;
  }

  function renderSessions() {
    var data = state.sessions || {};
    var bindings = Array.isArray(data.bindings) ? data.bindings : [];
    var streams = Array.isArray(data.streams) ? data.streams : [];
    var file = byId("sessionFile");
    if (file && data.file) file.textContent = data.file;
    var badge = byId("sessionBadge");
    if (badge) badge.textContent = data.unavailable ? "不可用" : bindings.length + " 个绑定";

    var list = byId("sessionList");
    if (list) {
      if (data.unavailable) {
        list.innerHTML = '<div class="empty">' + escapeHtml(data.unavailable) + "</div>";
      } else if (bindings.length === 0) {
        list.innerHTML = '<div class="empty">还没有绑定。聊天发来第一条消息时会自动绑定；也可以在下面手动加。</div>';
      } else {
        list.innerHTML = bindings.map(function (binding) {
          var title = binding.stream ? (binding.stream.title || "未命名") : "无日志";
          return '<div class="row mcp-row" data-session-row="' + escapeAttr(binding.surface) + '"><div class="mcp-main">' +
            '<div class="row"><b>' + escapeHtml(sessionChannelName(binding.channel) + " " + binding.key) + '</b><span class="badge muted mono">' + escapeHtml(binding.streamId) + "</span></div>" +
            '<div class="muted small mono">' + escapeHtml(binding.surface) + " → " + escapeHtml(title) + (binding.stream ? " · " + escapeHtml(binding.stream.streamId) : "") + "</div>" +
            '<div class="muted small">更新于 ' + escapeHtml(sessionWhen(binding.updatedAt)) + "</div>" +
            '</div><div class="mcp-actions">' +
            '<button type="button" class="btn ghost small" data-session-edit="' + escapeAttr(binding.surface) + '">改绑</button>' +
            '<button type="button" class="btn ghost small" data-session-unbind="' + escapeAttr(binding.surface) + '">解除</button>' +
            "</div></div>";
        }).join("");
      }
    }

    var surfaceSelect = byId("sessionSurface");
    if (surfaceSelect) {
      var wantedSurface = surfaceSelect.value;
      surfaceSelect.innerHTML = bindings.map(function (binding) {
        return '<option value="' + escapeAttr(binding.surface) + '">' + escapeHtml(sessionChannelName(binding.channel) + " " + binding.key) + "</option>";
      }).join("");
      if (wantedSurface) surfaceSelect.value = wantedSurface;
      if (!surfaceSelect.value && bindings.length) surfaceSelect.value = bindings[0].surface;
    }

    var target = byId("sessionTarget");
    if (target) {
      var wantedTarget = target.value;
      target.innerHTML = renderSessionStreamOptions(streams);
      if (wantedTarget) target.value = wantedTarget;
      if (!target.value && streams.length) target.value = streams[0].streamId;
    }
  }

  function loadSessions() {
    return api("/admin/api/bindings").then(function (data) {
      state.sessions = data || {};
      renderSessions();
    }).catch(fail);
  }

  function syncSessionTargetToSurface() {
    var surface = valueOf("sessionSurface");
    var data = state.sessions || {};
    var bindings = Array.isArray(data.bindings) ? data.bindings : [];
    var target = byId("sessionTarget");
    if (!target) return;
    for (var index = 0; index < bindings.length; index += 1) {
      if (bindings[index].surface === surface) {
        target.value = bindings[index].streamId;
        return;
      }
    }
  }

  function selectSession(surface) {
    var surfaceSelect = byId("sessionSurface");
    if (surfaceSelect) surfaceSelect.value = surface;
    syncSessionTargetToSurface();
    var form = byId("sessionRebindForm");
    if (form && form.scrollIntoView) form.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function saveSessionBind(event) {
    if (event && event.preventDefault) event.preventDefault();
    var surface = valueOf("sessionSurface");
    var streamId = valueOf("sessionStream").trim() || valueOf("sessionTarget");
    if (!surface || !streamId) {
      toast("先选聊天和目标会话", "warn");
      return;
    }
    var button = byId("sessionBindBtn");
    if (button) button.disabled = true;
    api("/admin/api/bindings/save", { method: "POST", body: { action: "bind", surface: surface, streamId: streamId } })
      .then(function (data) {
        state.sessions = data;
        var streamNode = byId("sessionStream");
        if (streamNode) streamNode.value = "";
        renderSessions();
        toast("已改绑，下一条消息就进新会话", "ok");
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function unbindSession(surface) {
    if (!surface) return;
    api("/admin/api/bindings/save", { method: "POST", body: { action: "unbind", surface: surface } })
      .then(function (data) {
        state.sessions = data;
        renderSessions();
        toast("已解除绑定，下一条消息按原来的哈希会话走", "ok");
      }).catch(fail);
  }

  function createSession(event) {
    if (event && event.preventDefault) event.preventDefault();
    var channel = valueOf("sessionChannel");
    var key = valueOf("sessionKey").trim();
    var title = valueOf("sessionTitle").trim();
    if (!key) {
      toast("先填聊天 ID", "warn");
      return;
    }
    var body = { action: "new", channel: channel, key: key };
    if (title) body.title = title;
    var button = byId("sessionNewBtn");
    if (button) button.disabled = true;
    api("/admin/api/bindings/save", { method: "POST", body: body })
      .then(function (data) {
        state.sessions = data;
        renderSessions();
        var keyNode = byId("sessionKey");
        if (keyNode) keyNode.value = "";
        var titleNode = byId("sessionTitle");
        if (titleNode) titleNode.value = "";
        toast("已新开会话并绑定", "ok");
      }).catch(fail).then(function () {
        if (button) button.disabled = false;
      });
  }

  function bindSelectedExisting() {
    var channel = valueOf("sessionChannel");
    var key = valueOf("sessionKey").trim();
    var streamId = valueOf("sessionStream").trim() || valueOf("sessionTarget");
    if (!key) {
      toast("先填聊天 ID", "warn");
      return;
    }
    if (!streamId) {
      toast("先在上面的「目标会话」里选一条", "warn");
      return;
    }
    api("/admin/api/bindings/save", { method: "POST", body: { action: "bind", channel: channel, key: key, streamId: streamId } })
      .then(function (data) {
        state.sessions = data;
        var streamNode = byId("sessionStream");
        if (streamNode) streamNode.value = "";
        renderSessions();
        toast("已绑定，这个聊天会和所选会话共享上下文", "ok");
      }).catch(fail);
  }

  function onSessionListClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var edit = target.closest("[data-session-edit]");
    if (edit) {
      selectSession(edit.getAttribute("data-session-edit"));
      return;
    }
    var remove = target.closest("[data-session-unbind]");
    if (remove) {
      var surface = remove.getAttribute("data-session-unbind");
      if (window.confirm("解除 " + surface + " 的绑定？这个聊天会退回它自己的哈希会话。")) unbindSession(surface);
    }
  }

  function loadMcp() {
    return api("/admin/api/mcp").then(function (data) {
      state.mcp = data || {};
      state.mcpServers = Array.isArray(data && data.servers) ? data.servers : [];
      renderMcp();
    }).catch(fail);
  }

  function renderMcp() {
    var data = state.mcp || {};
    var file = byId("mcpFile");
    if (file && data.file) file.textContent = data.file;
    var problems = Array.isArray(data.problems) ? data.problems : [];
    var banner = byId("mcpProblemBanner");
    var problemsNode = byId("mcpProblems");
    if (banner) banner.hidden = problems.length === 0;
    if (problemsNode) problemsNode.textContent = problems.join("　");

    var connected = 0;
    for (var i = 0; i < state.mcpServers.length; i++) {
      if (state.mcpServers[i] && state.mcpServers[i].status && state.mcpServers[i].status.status === "connected") connected++;
    }
    var badge = byId("mcpBadge");
    if (badge) {
      badge.className = "badge " + (state.mcpServers.length === 0 ? "muted" : connected === state.mcpServers.length ? "ok" : "warn");
      badge.textContent = state.mcpServers.length === 0 ? "未配置" : connected + "/" + state.mcpServers.length + " 已连接";
    }

    var list = byId("mcpList");
    if (!list) return;
    if (!state.mcpServers.length) {
      list.innerHTML = '<div class="empty">还没有配置 MCP 服务。在下面加一个，保存后立即可用。</div>';
      return;
    }
    list.innerHTML = state.mcpServers.map(function (server, index) {
      var status = (server && server.status) || {};
      var entry = (server && server.entry) || {};
      var tone = status.status === "connected" ? "ok" : status.status === "failed" ? "danger" : "warn";
      var stateText = status.status === "connected" ? "已连接" : status.status === "failed" ? "连接失败" : status.status === "unsupported" ? "不支持的传输方式" : "未连接";
      var tools = Array.isArray(status.tools) ? status.tools : [];
      var command = [entry.command].concat(Array.isArray(entry.args) ? entry.args : []).join(" ");
      var envKeys = entry.env && typeof entry.env === "object" ? Object.keys(entry.env) : [];
      return '<div class="row mcp-row"><div class="mcp-main">' +
        '<div class="row"><b class="mono">' + escapeHtml(server.name) + '</b><span class="badge ' + tone + '">' + escapeHtml(stateText) + "</span></div>" +
        '<div class="muted small mono">' + escapeHtml(command) + "</div>" +
        (envKeys.length ? '<div class="muted small">环境变量：' + escapeHtml(envKeys.join(", ")) + "</div>" : "") +
        (tools.length ? '<div class="muted small">' + tools.length + " 个工具：" + escapeHtml(tools.join(", ")) + "</div>" : "") +
        (status.error ? '<div class="small danger">' + escapeHtml(status.error) + "</div>" : "") +
        '</div><div class="mcp-actions">' +
        '<button type="button" class="btn ghost small" data-mcp-edit="' + index + '">编辑</button>' +
        '<button type="button" class="btn ghost small" data-mcp-remove="' + index + '">移除</button>' +
        "</div></div>";
    }).join("");
  }

  /** Splits an arguments line, honouring double quotes the way a shell would for simple values. */
  function splitArgs(text) {
    var out = [];
    var current = "";
    var quoted = false;
    var value = String(text || "");
    for (var i = 0; i < value.length; i++) {
      var ch = value.charAt(i);
      if (ch === '"') {
        quoted = !quoted;
        continue;
      }
      if (!quoted && (ch === " " || ch === TAB)) {
        if (current !== "") {
          out.push(current);
          current = "";
        }
        continue;
      }
      current += ch;
    }
    if (current !== "") out.push(current);
    return out;
  }

  function parseEnv(text) {
    var env = {};
    var lines = String(text || "").split(NEWLINE);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line === "" || line.charAt(0) === "#") continue;
      var at = line.indexOf("=");
      if (at <= 0) continue;
      env[line.slice(0, at).trim()] = line.slice(at + 1);
    }
    return env;
  }

  function mcpEntryFromForm() {
    var args = splitArgs((byId("mcpArgs") || {}).value);
    var env = parseEnv((byId("mcpEnv") || {}).value);
    var entry = { command: String((byId("mcpCommand") || {}).value || "").trim() };
    if (args.length) entry.args = args;
    if (Object.keys(env).length) entry.env = env;
    return entry;
  }

  function fillMcpForm(index) {
    var server = state.mcpServers[index];
    if (!server) return;
    var entry = server.entry || {};
    var nameNode = byId("mcpName");
    if (nameNode) nameNode.value = server.name || "";
    var commandNode = byId("mcpCommand");
    if (commandNode) commandNode.value = entry.command || "";
    var argsNode = byId("mcpArgs");
    if (argsNode) {
      argsNode.value = (Array.isArray(entry.args) ? entry.args : []).map(function (arg) {
        return arg.indexOf(" ") >= 0 ? '"' + arg + '"' : arg;
      }).join(" ");
    }
    var envNode = byId("mcpEnv");
    if (envNode) {
      var env = entry.env && typeof entry.env === "object" ? entry.env : {};
      envNode.value = Object.keys(env).map(function (key) { return key + "=" + env[key]; }).join(NEWLINE);
    }
  }

  function resetMcpForm() {
    ["mcpName", "mcpCommand", "mcpArgs", "mcpEnv"].forEach(function (id) {
      var node = byId(id);
      if (node) node.value = "";
    });
  }

  function saveMcpForm(event) {
    if (event) event.preventDefault();
    var name = String((byId("mcpName") || {}).value || "").trim();
    if (name === "") {
      toast("先给这个 MCP 服务起个名字", "warn");
      return;
    }
    var entry = mcpEntryFromForm();
    if (!entry.command) {
      toast("还没有填命令", "warn");
      return;
    }
    var next = state.mcpServers.map(function (server) {
      return { name: server.name, entry: server.entry };
    });
    var replaced = false;
    for (var i = 0; i < next.length; i++) {
      if (next[i].name === name) {
        next[i] = { name: name, entry: entry };
        replaced = true;
        break;
      }
    }
    if (!replaced) next.push({ name: name, entry: entry });
    var button = byId("mcpSaveBtn");
    if (button) button.disabled = true;
    api("/admin/api/mcp/save", { method: "POST", body: { servers: next } }).then(function (data) {
      if (data && data.ok === false) {
        toast(data.error || "保存失败", "warn");
        return;
      }
      toast("已生效：" + name + "，下一条消息就能用", "ok");
      resetMcpForm();
      if (data && Array.isArray(data.servers)) {
        state.mcp = data;
        state.mcpServers = data.servers;
        renderMcp();
      } else {
        loadMcp();
      }
    }).catch(fail).then(function () {
      if (button) button.disabled = false;
    });
  }

  function removeMcp(index) {
    var server = state.mcpServers[index];
    if (!server) return;
    if (typeof window !== "undefined" && window.confirm("移除 " + server.name + "？它的工具会立刻下架，正在跑的这一轮不受影响。") === false) return;
    var next = state.mcpServers.filter(function (item, at) { return at !== index; }).map(function (item) {
      return { name: item.name, entry: item.entry };
    });
    api("/admin/api/mcp/save", { method: "POST", body: { servers: next } }).then(function (data) {
      if (data && data.ok === false) {
        toast(data.error || "移除失败", "warn");
        return;
      }
      toast("已移除 " + server.name, "ok");
      if (data && Array.isArray(data.servers)) {
        state.mcp = data;
        state.mcpServers = data.servers;
        renderMcp();
      } else {
        loadMcp();
      }
    }).catch(fail);
  }

  function onMcpListClick(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var edit = target.getAttribute("data-mcp-edit");
    if (edit !== null) {
      fillMcpForm(Number(edit));
      return;
    }
    var remove = target.getAttribute("data-mcp-remove");
    if (remove !== null) removeMcp(Number(remove));
  }

  function loadPermissions() {
    startApprovalPolling();
    loadApprovals();
    return api("/admin/api/permissions").then(function (data) {
      state.permissions = data || {};
      state.permissionLevel = data && data.level ? String(data.level) : "workspace";
      state.permissionDirs = Array.isArray(data && data.directories) ? data.directories.slice() : [];
      renderPermissions();
    }).catch(fail);
  }

  function renderPermissions() {
    var data = state.permissions || {};
    var levels = Array.isArray(data.levels) ? data.levels : [];
    var container = byId("permLevels");
    var badgeElement = byId("permLevelBadge");
    var current = levels.filter(function (item) { return item.id === state.permissionLevel; })[0];
    if (badgeElement) {
      badgeElement.className = "badge " + (state.permissionLevel === "full" ? "warn" : state.permissionLevel === "readonly" ? "muted" : "ok");
      badgeElement.textContent = current ? current.name : state.permissionLevel;
    }
    if (container) {
      var html = "";
      for (var index = 0; index < levels.length; index++) {
        var level = levels[index];
        var checked = level.id === state.permissionLevel ? " checked" : "";
        html += '<label class="check perm-level"><input type="radio" name="permLevel" value="' + escapeHtml(level.id) + '"' + checked + '>' +
          '<span><b>' + escapeHtml(level.name) + '</b><br><span class="muted small">' + escapeHtml(level.hint) + '</span></span></label>';
      }
      container.innerHTML = html;
      container.onchange = function (event) {
        var target = event.target;
        if (target && target.name === "permLevel") state.permissionLevel = String(target.value);
      };
    }
    renderPermissionDirs(data.cwd);
    var blocked = byId("permBlocked");
    if (blocked) {
      var rules = Array.isArray(data.blockedCommands) ? data.blockedCommands : [];
      blocked.innerHTML = rules.map(function (rule) { return "<li>会" + escapeHtml(rule) + "</li>"; }).join("");
    }
  }

  function renderPermissionDirs(cwd) {
    var wrap = byId("permDirs");
    if (!wrap) return;
    if (!state.permissionDirs.length) {
      wrap.innerHTML = '<div class="empty">还没有额外目录。会话所在目录永远可用：<span class="mono">' + escapeHtml(cwd || "") + "</span></div>";
    } else {
      wrap.innerHTML = state.permissionDirs.map(function (entry, index) {
        var enabled = entry.enabled !== false;
        return '<div class="row perm-dir"><label class="check-inline"><input type="checkbox" data-perm-toggle="' + index + '"' + (enabled ? " checked" : "") + "> " +
          '<span class="mono">' + escapeHtml(entry.path) + "</span></label>" +
          '<span class="spacer"></span><button type="button" class="btn ghost small" data-perm-remove="' + index + '">移除</button></div>';
      }).join("");
    }
    var hint = byId("permRootsHint");
    if (hint && cwd) hint.textContent = "会话目录 " + cwd + " 始终包含在内。";
  }

  function addPermissionDirectory() {
    var input = byId("permDirInput");
    var path = input ? String(input.value || "").trim() : "";
    if (!path) return;
    var exists = state.permissionDirs.some(function (entry) { return entry.path === path; });
    if (!exists) state.permissionDirs.push({ path: path, enabled: true });
    if (input) input.value = "";
    renderPermissionDirs(state.permissions && state.permissions.cwd);
  }

  function onPermissionDirClick(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var removeIndex = target.getAttribute("data-perm-remove");
    var toggleIndex = target.getAttribute("data-perm-toggle");
    if (removeIndex !== null && removeIndex !== undefined) {
      state.permissionDirs.splice(Number(removeIndex), 1);
      renderPermissionDirs(state.permissions && state.permissions.cwd);
    } else if (toggleIndex !== null && toggleIndex !== undefined) {
      var entry = state.permissionDirs[Number(toggleIndex)];
      if (entry) {
        entry.enabled = target.checked !== false;
        renderPermissionDirs(state.permissions && state.permissions.cwd);
      }
    }
  }

  function savePermissions() {
    var button = byId("permSaveBtn");
    if (button) button.disabled = true;
    api("/admin/api/permissions/save", {
      method: "POST",
      body: { level: state.permissionLevel, directories: state.permissionDirs }
    }).then(function (data) {
      state.permissionLevel = data.level || state.permissionLevel;
      state.permissionDirs = Array.isArray(data.directories) ? data.directories.slice() : [];
      renderPermissions();
      toast("权限设置已保存，下一条消息就会按新权限执行", "success");
    }).catch(fail).then(function () {
      if (button) button.disabled = false;
    });
  }

  function loadApprovals() {
    return api("/admin/api/approvals").then(function (data) {
      state.approvals = data && Array.isArray(data.pending) ? data.pending : [];
      renderApprovals();
    }).catch(function () {
      /* 审批列表读不到不该打断页面其他部分 */
    });
  }

  function renderApprovals() {
    var list = byId("approvalList");
    var banner = byId("pendingBanner");
    var count = byId("pendingCount");
    var badgeElement = byId("pendingBadge");
    var total = state.approvals.length;
    if (banner) banner.hidden = total === 0;
    if (count) count.textContent = String(total);
    if (badgeElement) {
      badgeElement.className = "badge " + (total > 0 ? "warn" : "muted");
      badgeElement.textContent = String(total);
    }
    if (!list) return;
    if (!total) {
      list.innerHTML = '<div class="empty">没有等待确认的申请。</div>';
      return;
    }
    list.innerHTML = state.approvals.map(function (item) {
      return '<div class="card card-pad approval-card">' +
        '<div class="card-title">' + escapeHtml(item.toolName) + "</div>" +
        '<div class="card-sub mono">' + escapeHtml(item.summary) + "</div>" +
        '<div class="page-actions">' +
        '<button type="button" class="btn primary small" data-approve="' + escapeHtml(item.id) + '" data-choice="allow_once">允许这一次</button>' +
        '<button type="button" class="btn secondary small" data-approve="' + escapeHtml(item.id) + '" data-choice="deny">不允许</button>' +
        '<button type="button" class="btn ghost small" data-approve="' + escapeHtml(item.id) + '" data-choice="allow_always">允许这类，不再问</button>' +
        "</div></div>";
    }).join("");
  }

  function onApprovalClick(event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;
    var id = target.getAttribute("data-approve");
    if (!id) return;
    var choice = target.getAttribute("data-choice");
    target.disabled = true;
    api("/admin/api/approvals/answer", {
      method: "POST",
      body: { id: id, choice: choice }
    }).then(function () {
      toast("已处理", "success");
      return loadApprovals();
    }).catch(fail);
  }

  function loadSearch() {
    return api("/admin/api/search").then(function (data) {
      state.search = data || {};
      renderSearch();
    }).catch(fail);
  }

  function renderSearch() {
    var data = state.search || {};
    var providers = Array.isArray(data.providers) ? data.providers : [];
    var active = data.active;
    var badgeElement = byId("searchActive");
    if (badgeElement) {
      if (!active) badgeElement.innerHTML = badge("已关闭", "warn");
      else {
        var current = providers.filter(function (item) { return item.id === active; })[0];
        badgeElement.innerHTML = badge((current ? current.label : active), current && !current.keyless ? "ok" : "muted") +
          (current && !current.keyless ? "" : ' <span class="muted small">无 key，可能不稳定</span>');
      }
    }
    var note = byId("searchActiveNote");
    if (note) {
      var pinnedWithoutKey = data.pinned && !active;
      if (pinnedWithoutKey) {
        note.innerHTML = '已指定 <span class="mono">WEB_SEARCH_PROVIDER=' + escapeHtml(String(data.requested)) + '</span>，但它需要的 key 没有配置，所以 <span class="mono">web_search</span> 不会注册。填上 key 或把「优先使用」改回自动。';
      } else if (!active) {
        note.textContent = "web_search 已关闭，只保留 web_fetch。";
      } else {
        note.textContent = data.pinned ? "已显式指定，不会自动换源。" : "自动选择：有 key 的优先于无 key 的。";
      }
    }

    var list = byId("searchProviders");
    if (list) {
      var rows = "";
      providers.forEach(function (provider) {
        var status = provider.hasKey ? badge("已配置", "ok") : provider.keyless ? badge("无需 key", "muted") : badge("未配置", "muted");
        rows += kvRow(
          escapeHtml(provider.label),
          status + (provider.hasKey && provider.envKey
            ? ' <button type="button" class="btn small secondary" data-clear-search="' + escapeHtml(provider.id) + '">清除</button>'
            : "") + ' <button type="button" class="btn small secondary" data-test-search="' + escapeHtml(provider.id) + '">测试</button>' +
            '<div class="muted small">' + escapeHtml(provider.blurb) + (provider.envKey ? ' · <span class="mono">' + escapeHtml(provider.envKey) + "</span>" : "") + "</div>"
        );
      });
      rows += '<div class="muted small" id="searchTestResult"></div>';
      list.innerHTML = rows;
    }

    var select = byId("search-provider");
    if (select) select.value = data.requested ? String(data.requested) : "";
  }

  function saveSearch() {
    var body = {};
    ["tavily", "exa", "brave"].forEach(function (id) {
      var value = valueOf("search-" + id).trim();
      if (value) body[id] = value;
    });
    var select = byId("search-provider");
    var provider = select ? select.value : "";
    var current = state.search || {};
    var currentRequested = current.requested ? String(current.requested) : "";
    if (provider !== currentRequested) body.provider = provider;
    if (Object.keys(body).length === 0) {
      toast("没有需要保存的改动", "error");
      return;
    }
    var button = byId("searchSaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/search/save", { method: "POST", body: body }).then(function () {
      setBusy(button, false);
      ["tavily", "exa", "brave"].forEach(function (id) {
        var input = byId("search-" + id);
        if (input) input.value = "";
      });
      toast("已保存，下一个会话生效", "success");
      return loadSearch();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function clearSearchKey(id) {
    if (!window.confirm("确定清除 " + id + " 的 API Key 吗？")) return;
    api("/admin/api/search/save", { method: "POST", body: { clear: id } }).then(function () {
      toast("已清除 " + id + " 的 key", "success");
      return loadSearch();
    }).catch(fail);
  }

  function testSearch(id) {
    var target = byId("searchTestResult");
    if (target) target.textContent = "正在用 " + id + " 发一次真实查询…";
    var draftInput = byId("search-" + id);
    var body = { provider: id, query: "web search connectivity check" };
    if (draftInput && draftInput.value.trim()) body.key = draftInput.value.trim();
    api("/admin/api/search/test", { method: "POST", body: body }).then(function (data) {
      if (!target) return;
      if (data && data.ok) {
        var titles = (data.sample || []).map(function (item) { return item.title; }).join(" / ");
        target.innerHTML = '<span style="color:var(--success)">✓ ' + escapeHtml(id) + " 可用，" + data.count + " 条结果，" + data.elapsedMs + 'ms</span> <span class="muted small">' + escapeHtml(titles) + "</span>";
      } else {
        target.innerHTML = '<span style="color:var(--danger)">✗ ' + escapeHtml(id) + " 不可用：" + escapeHtml(String((data && data.error) || "unknown error")) + "</span>";
      }
    }).catch(function (error) {
      if (target) target.innerHTML = '<span style="color:var(--danger)">✗ ' + escapeHtml(String(error && error.message ? error.message : error)) + "</span>";
    });
  }

  /* ---------- 定时任务 ---------- */

  function loadSchedules() {
    return api("/admin/api/schedules").then(function (data) {
      // "reminders" is the current shape; "schedules" is the older watch.json one,
      // still returned by an entry point that has no reminder store.
      state.schedules = data && Array.isArray(data.reminders) ? data.reminders : data && Array.isArray(data.schedules) ? data.schedules : [];
      state.watchFile = data && data.file ? String(data.file) : data && data.watchFile ? String(data.watchFile) : "";
      state.reminderProblems = data && Array.isArray(data.problems) ? data.problems : [];
      state.reminderCounts = data && data.counts ? data.counts : null;
      renderSchedules();
    }).catch(fail);
  }

  function findSchedule(name) {
    for (var index = 0; index < state.schedules.length; index++) {
      var schedule = state.schedules[index];
      if (schedule && String(schedule.name) === String(name)) return schedule;
    }
    return null;
  }

  function reminderWhen(item) {
    if (item && item.kind === "cron") return "重复 " + display(item.cron) + "（" + display(item.timezone || "本机时区") + "）";
    if (item && item.at) return formatClock(Number(item.at));
    return display(item && item.cron);
  }

  /** A local "12-01 17:04" — short enough for a table cell. */
  function formatClock(at) {
    if (!at) return "—";
    var date = new Date(Number(at));
    if (isNaN(date.getTime())) return "—";
    var pad = function (value) { return (value < 10 ? "0" : "") + value; };
    return pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function renderSchedules() {
    var fileLine = byId("scheduleFile");
    if (fileLine) fileLine.textContent = "配置文件：" + (state.watchFile || "~/.steve/reminders.json");
    var counts = state.reminderCounts;
    if (counts && fileLine) fileLine.textContent += "（待触发 " + counts.upcoming + " 条）";
    var banner = byId("scheduleProblemBanner");
    var problems = byId("scheduleProblems");
    if (banner && problems) {
      if (state.reminderProblems.length) {
        banner.hidden = false;
        problems.innerHTML = state.reminderProblems.map(function (item) {
          return "<li>" + escapeHtml(String(item)) + "</li>";
        }).join("");
      } else {
        banner.hidden = true;
        problems.innerHTML = "";
      }
    }
    var rows = byId("scheduleRows");
    if (!rows) return;
    if (!state.schedules.length) {
      rows.innerHTML = '<tr><td colspan="7"><div class="empty">还没有提醒。可以直接对 steve 说「10 分钟后提醒我开会」，或者点右上角「新增提醒」。</div></td></tr>';
      return;
    }
    var html = "";
    for (var index = 0; index < state.schedules.length; index++) {
      var schedule = state.schedules[index];
      var name = schedule.name === undefined || schedule.name === null ? "" : String(schedule.name);
      var actions = "";
      actions += '<button type="button" class="btn secondary small" data-act="edit" data-name="' + escapeHtml(name) + '">编辑</button>';
      actions += '<button type="button" class="btn danger small" data-act="delete" data-name="' + escapeHtml(name) + '">删除</button>';
      var channelLabel =
        schedule.deliver === "surface"
          ? schedule.channel === "feishu"
            ? "飞书"
            : "微信"
          : "静默";
      var channelTone = schedule.deliver === "surface" ? "ok" : "info";
      var result = schedule.lastError ? badge("失败", "danger") : schedule.lastFiredAt ? badge("已执行", "ok") : '<span class="muted small">尚未触发</span>';
      if (schedule.lastFiredAt) result += ' <span class="muted small">' + escapeHtml(formatClock(schedule.lastFiredAt)) + "</span>";
      var runs = Array.isArray(schedule.runs) ? schedule.runs : [];
      var lastRun = runs.length ? runs[0] : null;
      var runsCell = "";
      if (lastRun) {
        runsCell += badge(runStatusText(lastRun.status), runStatusTone(lastRun.status));
        runsCell += ' <span class="muted small">' + escapeHtml(formatClock(lastRun.at)) + "</span>";
        var filesCount = Array.isArray(lastRun.files) ? lastRun.files.length : 0;
        if (filesCount) runsCell += ' <span class="muted small">· ' + filesCount + " 个文件</span>";
        if (lastRun.summary) runsCell += '<div class="muted small trace-clip">' + escapeHtml(String(lastRun.summary).split(NEWLINE)[0]) + "</div>";
      } else {
        runsCell = '<span class="muted small">还没有执行记录</span>';
      }
      actions += '<button type="button" class="btn secondary small" data-act="runs" data-name="' + escapeHtml(name) + '">记录</button>';
      html += "<tr>";
      html += '<td class="cell-strong">' + escapeHtml(display(schedule.prompt || name)) + '<div class="muted small cell-mono">' + escapeHtml(name) + "</div></td>";
      html += '<td class="cell-mono">' + escapeHtml(reminderWhen(schedule)) + "</td>";
      html += '<td class="cell-mono">' + escapeHtml(formatClock(schedule.nextAt)) + "</td>";
      html += "<td>" + badge(channelLabel, channelTone) + "</td>";
      html += "<td>" + result + (schedule.lastError ? '<div class="muted small">' + escapeHtml(String(schedule.lastError)) + "</div>" : "") + "</td>";
      html += "<td>" + runsCell + "</td>";
      html += '<td><div class="cell-actions">' + actions + "</div></td>";
      html += "</tr>";
    }
    rows.innerHTML = html;
  }

  function runStatusText(status) {
    if (status === "delivered") return "已推送";
    if (status === "failed") return "失败";
    return "静默完成";
  }

  function runStatusTone(status) {
    if (status === "delivered") return "ok";
    if (status === "failed") return "danger";
    return "info";
  }

  /** The whole point of a silent task: what it did, which files it touched. */
  function openScheduleRuns(name) {
    var schedule = findSchedule(name);
    var card = byId("scheduleRunsCard");
    if (!schedule || !card) return;
    card.hidden = false;
    var title = byId("scheduleRunsTitle");
    if (title) title.textContent = "执行记录 · " + name;
    var body = byId("scheduleRunsBody");
    if (!body) return;
    var runs = Array.isArray(schedule.runs) ? schedule.runs : [];
    if (!runs.length) {
      body.innerHTML = '<div class="empty">还没有执行记录。到点跑过一次之后，这里会写清楚它做了什么、用了哪些工具、写了哪些文件。</div>';
    } else {
      var html = '<div class="stack">';
      for (var index = 0; index < runs.length; index++) {
        var run = runs[index] || {};
        html += '<div class="card card-pad">';
        html += '<div class="row">' + badge(runStatusText(run.status), runStatusTone(run.status));
        html += ' <span class="muted small">' + escapeHtml(formatClock(run.at)) + "</span></div>";
        if (run.summary) html += '<div class="trace-run-output" style="white-space:pre-wrap">' + escapeHtml(String(run.summary)) + "</div>";
        if (Array.isArray(run.tools) && run.tools.length) {
          html += '<div class="muted small mt">工具：' + escapeHtml(run.tools.join("、")) + "</div>";
        }
        if (Array.isArray(run.files) && run.files.length) {
          html += '<div class="mt"><div class="muted small">写过的文件</div><ul class="plain-list mono small">';
          for (var f = 0; f < run.files.length; f++) html += "<li>" + escapeHtml(String(run.files[f])) + "</li>";
          html += "</ul></div>";
        }
        if (run.detail) html += '<div class="muted small">投递：' + escapeHtml(String(run.detail)) + "</div>";
        if (run.error) html += '<div class="small" style="color:var(--danger)">错误：' + escapeHtml(String(run.error)) + "</div>";
        if (run.runId) {
          html += '<div class="row mt"><button type="button" class="btn ghost small" data-run-trace="1" data-name="' +
            escapeHtml(String(name)) + '" data-runid="' + escapeHtml(String(run.runId)) + '" data-stream="' +
            escapeHtml(String(run.streamId || "reminder-" + name)) + '">查看执行轨迹</button></div>';
        }
        html += "</div>";
      }
      html += "</div>";
      body.innerHTML = html;
    }
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (scrollError) {
      /* 忽略 */
    }
  }

  function closeScheduleRuns() {
    var card = byId("scheduleRunsCard");
    if (card) card.hidden = true;
  }

  // A run record keeps its stream and runId, so the page can open the same
  // trace view the trace tab uses for one run: prompt, turns, tools, results.
  function openScheduleRunTrace(name, runId, streamId) {
    var card = byId("scheduleRunTraceCard");
    var body = byId("scheduleRunTraceBody");
    var title = byId("scheduleRunTraceTitle");
    if (!card || !body) return;
    card.hidden = false;
    if (title) title.textContent = "执行轨迹 · " + name;
    body.innerHTML = '<div class="loading">加载中…</div>';
    var url = "/admin/api/traces?streamId=" + encodeURIComponent(streamId) +
      "&runId=" + encodeURIComponent(runId) + "&reveal=1";
    api(url).then(function (data) {
      var runs = Array.isArray(data.background) ? data.background.slice() : [];
      if (!runs.length) {
        var requests = Array.isArray(data.requests) ? data.requests : [];
        for (var index = 0; index < requests.length; index += 1) {
          runs = runs.concat(Array.isArray(requests[index].runs) ? requests[index].runs : []);
        }
      }
      if (!runs.length) {
        body.innerHTML = '<div class="empty">这次运行没有留下轨迹。</div>';
        return;
      }
      body.innerHTML = renderTraceRun(runs[0]);
    }).catch(function (error) {
      body.innerHTML = '<div class="banner danger"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 19h18L12 4ZM12 10v4M12 17h.01"/></svg><span>' +
        escapeHtml(String(error && error.message ? error.message : error)) + "</span></div>";
    });
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (scrollError) {
      /* 忽略 */
    }
  }

  function onScheduleRowClick(event) {
    var button = closestButton(event.target);
    if (!button) return;
    var action = button.getAttribute("data-act");
    var name = button.getAttribute("data-name") || "";
    if (action === "edit") {
      var schedule = findSchedule(name);
      if (schedule) openScheduleForm(schedule);
    } else if (action === "runs") {
      openScheduleRuns(name);
    } else if (action === "delete") {
      deleteSchedule(name);
    } else if (action === "run") {
      runSchedule(name, button);
    }
  }

  function openScheduleForm(schedule) {
    state.editingScheduleName = schedule && schedule.name !== undefined && schedule.name !== null ? String(schedule.name) : "";
    var card = byId("scheduleFormCard");
    if (!card) return;
    card.hidden = false;
    var title = byId("scheduleFormTitle");
    if (title) title.textContent = state.editingScheduleName ? "编辑提醒" : "新增提醒";
    var nameInput = byId("sc-name");
    if (nameInput) {
      nameInput.value = schedule ? String(schedule.name || "") : "";
      nameInput.disabled = !!state.editingScheduleName;
    }
    var nameHint = byId("scheduleNameHint");
    if (nameHint) nameHint.textContent = state.editingScheduleName ? "编辑时名称不可修改。" : "名称用于标识任务，保存后不可修改。";
    var cronInput = byId("sc-cron");
    if (cronInput) cronInput.value = schedule ? String(schedule.cron || "") : "";
    var timezoneInput = byId("sc-timezone");
    if (timezoneInput) timezoneInput.value = schedule ? String(schedule.timezone || "") : "";
    var promptInput = byId("sc-prompt");
    if (promptInput) promptInput.value = schedule ? String(schedule.prompt || "") : "";
    var planInput = byId("sc-plan");
    if (planInput) planInput.value = schedule && Array.isArray(schedule.plan) ? schedule.plan.join(NEWLINE) : "";
    var deliverInput = byId("sc-deliver");
    if (deliverInput) deliverInput.value = schedule && schedule.deliver === "surface" ? String(schedule.channel || "feishu") : "none";
    var keyInput = byId("sc-key");
    if (keyInput) keyInput.value = schedule && schedule.deliver === "surface" ? String(schedule.key || "") : "";
    try {
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (scrollError) {
      /* 忽略 */
    }
    if (nameInput && !nameInput.disabled) nameInput.focus();
  }

  function closeScheduleForm() {
    state.editingScheduleName = "";
    var card = byId("scheduleFormCard");
    if (card) card.hidden = true;
  }

  function saveSchedule() {
    var name = valueOf("sc-name").trim();
    if (!name) {
      toast("请填写任务名称", "error");
      return;
    }
    var cron = valueOf("sc-cron").trim();
    if (splitWords(cron).length !== 5) {
      toast("cron 需要 5 段：分 时 日 月 周", "error");
      return;
    }
    var prompt = valueOf("sc-prompt").trim();
    if (!prompt) {
      toast("请填写到点要做的事", "error");
      return;
    }
    var plan = valueOf("sc-plan")
      .split(NEWLINE)
      .map(function (line) {
        return line.trim();
      })
      .filter(function (line) {
        return line.length > 0;
      });
    var deliver = valueOf("sc-deliver") || "none";
    var key = valueOf("sc-key").trim();
    if (deliver !== "none" && !key) {
      toast("推送到聊天要填会话 ID；想静默执行就把推送方式换成「静默执行」", "error");
      return;
    }
    // Scheduled tasks run with every tool allowed; the plan line is kept as a
    // note of what this task is expected to use, not as a permission gate.
    var body = { name: name, cron: cron, prompt: prompt };
    if (plan.length > 0) body.plan = plan;
    if (deliver !== "none") body.deliverTo = { channel: deliver, key: key };
    var timezone = valueOf("sc-timezone").trim();
    if (timezone) body.timezone = timezone;
    var button = byId("scheduleSaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/schedules/save", { method: "POST", body: body }).then(function (data) {
      setBusy(button, false);
      if (data && data.ok === false) {
        toast(String(data.error || "保存失败"), "error");
        return undefined;
      }
      closeScheduleForm();
      toast("提醒已保存，下一分钟起生效", "success");
      return loadSchedules();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function deleteSchedule(name) {
    if (!name) return;
    if (!window.confirm("确定删除提醒「" + name + "」吗？删掉之后到点就不会再通知了。")) return;
    api("/admin/api/schedules/delete", { method: "POST", body: { name: name } }).then(function (data) {
      if (data && data.ok === false) {
        toast(String(data.error || "删除失败"), "error");
        return undefined;
      }
      toast("提醒已删除", "success");
      return loadSchedules();
    }).catch(fail);
  }

  function runSchedule(name, button) {
    if (!name) return;
    setBusy(button, true, "提交中…");
    api("/admin/api/schedules/run", { method: "POST", body: { name: name } }).then(function (data) {
      setBusy(button, false);
      var runId = data && data.runId !== undefined && data.runId !== null ? String(data.runId) : "—";
      toast("已提交，runId=" + runId, "success");
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  /* ---------- 系统 ---------- */

  function loadSystem() {
    return api("/admin/api/system").then(function (data) {
      state.system = data || {};
      state.sysFiles = Array.isArray(data && data.files) ? data.files : [];
      renderSystem();
      renderContextWindow();
      return loadSelectedFile();
    }).catch(fail);
  }

  function renderSystem() {
    var system = state.system || {};
    var grid = byId("systemGrid");
    if (grid) {
      var versionText = system.version ? String(system.version) : "—";
      if (versionText !== "—" && versionText.charAt(0) !== "v") versionText = "v" + versionText;
      var html = "";
      html += statCard("版本", escapeHtml(versionText));
      html += statCard("Node 版本", escapeHtml(display(system.node)), { mono: true });
      html += statCard("PID", escapeHtml(display(system.pid)), { mono: true });
      html += statCard("工作目录", escapeHtml(display(system.cwd)), { mono: true, small: true, wide: true });
      html += statCard("streams 目录", escapeHtml(display(system.streamsDir)), { mono: true, small: true, wide: true });
      grid.innerHTML = html;
    }
    var levelInput = byId("logLevel");
    if (levelInput) levelInput.value = system.logLevel || "info";
    var logDirInput = byId("logDir");
    if (logDirInput) logDirInput.value = system.logDir || "";
    var personaInput = byId("persona");
    if (personaInput) personaInput.value = system.persona || "";
  }

  function findSysFile(path) {
    for (var index = 0; index < state.sysFiles.length; index++) {
      var item = state.sysFiles[index];
      if (!item || !item.path) continue;
      var itemPath = String(item.path);
      if (itemPath === path || (itemPath.length > path.length && itemPath.slice(-path.length) === path)) return item;
    }
    return null;
  }

  function loadSelectedFile() {
    var pre = byId("fileContent");
    if (!pre) return Promise.resolve();
    pre.textContent = "加载中…";
    var path = state.filePath;
    var reveal = state.fileReveal ? "1" : "0";
    var badgeElement = byId("fileMaskBadge");
    var meta = byId("fileMeta");
    var url = "/admin/api/files?path=" + encodeURIComponent(path) + "&reveal=" + reveal;
    return api(url).then(function (data) {
      var masked = data && data.masked === true;
      if (badgeElement) badgeElement.innerHTML = masked ? badge("敏感值已掩码", "warn") : badge("未掩码", "muted");
      var content = data && typeof data.content === "string" ? data.content : "";
      pre.textContent = content ? content : "(文件为空)";
      if (meta) {
        var fileInfo = findSysFile(path);
        var metaText = "配置文件：" + path;
        if (fileInfo) {
          metaText += " · " + formatBytes(fileInfo.size) + " · 更新于 " + formatTime(fileInfo.mtime);
        }
        if (masked) metaText += " · 敏感值已掩码";
        meta.textContent = metaText;
      }
    }).catch(function (error) {
      pre.textContent = "无法读取文件：" + (error && error.message ? error.message : "未知错误");
      if (badgeElement) badgeElement.innerHTML = badge("读取失败", "danger");
      fail(error);
    });
  }

  function formatWindow(value) {
    var number = Number(value);
    if (!isFinite(number) || number <= 0) return "-";
    if (number >= 1000000 && number % 100000 === 0) return (number / 1000000) + "M";
    if (number >= 1000 && number % 1000 === 0) return (number / 1000) + "k";
    return String(number);
  }

  function renderContextWindow() {
    var system = state.system || {};
    var windowInput = byId("contextWindow");
    if (windowInput) windowInput.value = system.contextWindow ? String(system.contextWindow) : "";
    var replyInput = byId("maxTokens");
    if (replyInput) replyInput.value = system.maxTokens ? String(system.maxTokens) : "";
    var source = system.contextWindowSource ? String(system.contextWindowSource) : "default";
    var window = system.contextWindow ? Number(system.contextWindow) : 0;
    var badgeElement = byId("contextWindowBadge");
    if (badgeElement) {
      if (source === "env") badgeElement.innerHTML = badge("来自环境变量", "warn");
      else if (source === "admin") badgeElement.innerHTML = badge("来自 admin.json", "muted");
      else badgeElement.innerHTML = badge("默认值", "muted");
    }
    var hint = byId("contextWindowHint");
    if (hint) {
      if (source === "env") {
        hint.textContent = "当前生效 " + formatWindow(window) + "：进程读到了 LLM_CONTEXT_WINDOW=" + Number(system.contextWindowEnv || 0) +
          "，它的优先级高于这里。要在这里改，先从 ~/.steve/.env 里删掉 LLM_CONTEXT_WINDOW 再重启。";
      } else {
        hint.textContent = "当前生效 " + formatWindow(window) + "（约 " + formatWindow(Math.floor(window * 0.75)) + " 时开始压缩历史）。上限 " +
          formatWindow(system.contextWindowMax || 10000000) + "。";
      }
    }
    var replyHint = byId("maxTokensHint");
    if (replyHint) {
      if (system.maxTokensSource === "env") {
        replyHint.textContent = "当前生效 " + formatWindow(system.maxTokens) + "：进程读到了 LLM_MAX_TOKENS=" + Number(system.maxTokensEnv || 0) +
          "，它的优先级高于这里。要在这里改，先从 ~/.steve/.env 里删掉 LLM_MAX_TOKENS 再重启。";
      } else {
        replyHint.textContent = "当前生效 " + formatWindow(system.maxTokens || 8192) + "。太大会拖长每次请求，太小会截断长回答。";
      }
    }
  }

  function saveContextWindow() {
    var raw = valueOf("contextWindow").trim().replace(/[,\uFF0C_\s]/g, "");
    var rawReply = valueOf("maxTokens").trim().replace(/[,\uFF0C_\s]/g, "");
    var button = byId("contextSaveBtn");
    if (raw === "" || !/^[0-9]+$/.test(raw)) {
      toast("请填写窗口大小（正整数 tokens）", "warn");
      return;
    }
    if (rawReply === "" || !/^[0-9]+$/.test(rawReply)) {
      toast("请填写单次回复上限（正整数 tokens）", "warn");
      return;
    }
    setBusy(button, true, "保存中…");
    api("/admin/api/system/save", { method: "POST", body: { contextWindow: Number(raw), maxTokens: Number(rawReply) } }).then(function (data) {
      setBusy(button, false);
      if (data && data.restartRequired) {
        toast("窗口设置已保存，重启服务后生效", "success");
        showRestartBanner();
      } else {
        toast("窗口设置未变化", "success");
      }
      if (data && (data.contextWindowSource === "env" || data.maxTokensSource === "env")) {
        toast("注意：LLM_CONTEXT_WINDOW / LLM_MAX_TOKENS 仍然优先生效，需从 .env 删除后重启", "warn");
      }
      return loadSystem();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function saveSystem() {
    var level = valueOf("logLevel") || "info";
    var logDir = valueOf("logDir").trim();
    var button = byId("logSaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/system/save", { method: "POST", body: { logLevel: level, logDir: logDir } }).then(function () {
      setBusy(button, false);
      toast("日志设置已保存", "success");
      return loadSystem();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function savePersona() {
    var text = valueOf("persona");
    var button = byId("personaSaveBtn");
    setBusy(button, true, "保存中…");
    api("/admin/api/system/save", { method: "POST", body: { persona: text } }).then(function () {
      setBusy(button, false);
      toast("角色设定已保存，新会话生效", "success");
      return loadSystem();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  /* ---------- 重启与通用 ---------- */

  function showRestartBanner() {
    var banner = byId("restartBanner");
    if (banner) banner.hidden = false;
  }

  /* 没有可用模型时一直提示：这是新机器第一眼看到的状态，服务没坏，只是还没配。
     一旦配好（下一条消息就会用上），横幅自己消失，不需要刷新。 */
  function renderModelBanner(configState) {
    var banner = byId("modelBanner");
    if (!banner) return;
    var missing = !configState || configState.source === "none" || configState.source === undefined;
    banner.hidden = !missing;
    if (!missing) return;
    var text = byId("modelBannerText");
    if (text && configState && configState.reason) {
      text.textContent = configState.reason + " 配置好之后，下一条消息就会生效，不需要重启。";
    }
    // The banner is the one screen a fresh install lands on, so it also says what
    // the chat channels will show until a model exists — otherwise "为什么飞书那边
    // 没回复" has no answer anywhere in the console.
    var note = byId("modelBannerNote");
    if (note) {
      note.hidden = false;
      note.textContent = "在此之前，飞书 / 微信 / 接口发来的消息会立刻失败，失败原因就是上面这句话。";
    }
  }

  function hideRestartBanner() {
    var banner = byId("restartBanner");
    if (banner) banner.hidden = true;
  }

  /* 重启：服务自己会退出并拉起新进程（steve start 的父进程看管，或者派生一个
     steve-reload）。页面这边只需要等到它回来 —— 轮询 /admin/api/system 直到成功。 */
  var RESTART_POLL_MS = 1000;
  var RESTART_GIVE_UP_MS = 60000;

  function waitForServiceBack() {
    var started = Date.now();
    function tick() {
      if (Date.now() - started > RESTART_GIVE_UP_MS) {
        setConn("bad", "没等到服务");
        toast("重启后 60 秒仍未恢复连接，请用 steve status 在终端确认", "error");
        return;
      }
      setTimeout(function () {
        api("/admin/api/system").then(function () {
          setConn("ok", "已连接");
          hideRestartBanner();
          toast("服务已重启", "success");
          loadOverview();
        }).catch(function () {
          // 正常：旧进程正在退出或新进程还没监听，继续等。
          tick();
        });
      }, RESTART_POLL_MS);
    }
    tick();
  }

  function restartService(button) {
    if (!window.confirm("确定要重启 Steve 服务吗？进行中的请求可能中断，重启后页面会自动重连。")) return;
    setBusy(button, true, "提交中…");
    api("/admin/api/system/restart", { method: "POST", body: {} }).then(function () {
      setBusy(button, false);
      hideRestartBanner();
      setConn("idle", "重启中…");
      toast("重启指令已提交，正在等服务回来…", "success");
      waitForServiceBack();
    }).catch(function (error) {
      setBusy(button, false);
      fail(error);
    });
  }

  function setBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (button.getAttribute("data-idle-label") === null) {
        button.setAttribute("data-idle-label", button.textContent || "");
      }
      button.disabled = true;
      if (label) button.textContent = label;
    } else {
      button.disabled = false;
      var idle = button.getAttribute("data-idle-label");
      if (idle !== null) button.textContent = idle;
    }
  }

  /* ---------- 事件绑定与启动 ---------- */

  function wireEvents() {
    var loginForm = byId("loginForm");
    if (loginForm) loginForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var input = byId("loginToken");
      var token = input ? String(input.value || "").trim() : "";
      if (!token) {
        var hint = byId("loginHint");
        if (hint) hint.textContent = "请输入 Token 后再登录。";
        return;
      }
      state.token = token;
      try {
        localStorage.setItem(TOKEN_KEY, token);
      } catch (error) {
        /* 忽略 */
      }
      hideLogin();
      toast("登录成功", "success");
      applyRoute();
    });

    var themeToggle = byId("themeToggle");
    if (themeToggle) themeToggle.addEventListener("click", function () {
      var next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      applyTheme(next, true);
    });

    var navToggle = byId("navToggle");
    if (navToggle) navToggle.addEventListener("click", toggleSidebar);
    var scrim = byId("scrim");
    if (scrim) scrim.addEventListener("click", closeSidebar);

    var navItems = document.querySelectorAll(".nav-item");
    for (var navIndex = 0; navIndex < navItems.length; navIndex++) {
      navItems[navIndex].addEventListener("click", closeSidebar);
    }

    var errorClose = byId("errorClose");
    if (errorClose) errorClose.addEventListener("click", hideError);

    var refreshBtn = byId("refreshBtn");
    if (refreshBtn) refreshBtn.addEventListener("click", function () {
      var glyph = byId("refreshGlyph");
      if (glyph) {
        glyph.classList.add("spin");
        setTimeout(function () {
          glyph.classList.remove("spin");
        }, 700);
      }
      if (!state.token) {
        showLogin();
        return;
      }
      loadCurrent();
    });

    var providerNewBtn = byId("providerNewBtn");
    if (providerNewBtn) providerNewBtn.addEventListener("click", function () {
      openProviderForm(null);
    });
    var providerCancelBtn = byId("providerCancelBtn");
    if (providerCancelBtn) providerCancelBtn.addEventListener("click", closeProviderForm);
    var pickModelsBtn = byId("pv-pickModels");
    if (pickModelsBtn) pickModelsBtn.addEventListener("click", openModelPicker);
    var addModelBtn = byId("pv-addModel");
    if (addModelBtn) addModelBtn.addEventListener("click", addManualModel);
    var modelRowsWrap = byId("pv-modelRows");
    if (modelRowsWrap) {
      modelRowsWrap.addEventListener("input", function (event) {
        var input = event.target;
        if (!input || input.getAttribute("data-role") !== "id") return;
        var rowElement = input.parentElement;
        var rowIndex = rowElement ? Number(rowElement.getAttribute("data-index")) : -1;
        if (rowIndex >= 0 && state.modelRows[rowIndex]) state.modelRows[rowIndex].id = input.value;
      });
      modelRowsWrap.addEventListener("click", function (event) {
        var button = event.target && event.target.closest ? event.target.closest("[data-role=remove]") : null;
        if (!button) return;
        var rowElement = button.parentElement;
        var rowIndex = rowElement ? Number(rowElement.getAttribute("data-index")) : -1;
        if (rowIndex >= 0) {
          state.modelRows.splice(rowIndex, 1);
          renderModelRows();
        }
      });
    }
    var pickerCloseBtn = byId("modelPickerClose");
    if (pickerCloseBtn) pickerCloseBtn.addEventListener("click", closeModelPicker);
    var pickerCancelBtn = byId("modelPickerCancel");
    if (pickerCancelBtn) pickerCancelBtn.addEventListener("click", closeModelPicker);
    var pickerConfirmBtn = byId("modelPickerConfirm");
    if (pickerConfirmBtn) pickerConfirmBtn.addEventListener("click", confirmModelPicker);
    var pickerSearchInput = byId("modelPickerSearch");
    if (pickerSearchInput) pickerSearchInput.addEventListener("input", renderPickerList);
    var pickerListElement = byId("modelPickerList");
    if (pickerListElement) pickerListElement.addEventListener("change", onPickerChange);
    var pickerBackdrop = byId("modelPicker");
    if (pickerBackdrop) pickerBackdrop.addEventListener("click", function (event) {
      if (event.target === pickerBackdrop) closeModelPicker();
    });
    var providerForm = byId("providerForm");
    if (providerForm) providerForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveProvider();
    });
    var providerRows = byId("providerRows");
    if (providerRows) providerRows.addEventListener("click", onProviderRowClick);

    var gatewayForm = byId("gatewayForm");
    if (gatewayForm) gatewayForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveGateway();
    });
    var gatewayClearBtn = byId("gatewayClearBtn");
    if (gatewayClearBtn) gatewayClearBtn.addEventListener("click", clearGateway);
    var wechatLoginBtn = byId("wechatLoginBtn");
    if (wechatLoginBtn) wechatLoginBtn.addEventListener("click", openWechatLogin);
    var wechatLogoutBtn = byId("wechatLogoutBtn");
    if (wechatLogoutBtn) wechatLogoutBtn.addEventListener("click", logoutWechat);
    var wechatLoginClose = byId("wechatLoginClose");
    if (wechatLoginClose) wechatLoginClose.addEventListener("click", closeWechatLogin);
    var wechatLoginCancel = byId("wechatLoginCancel");
    if (wechatLoginCancel) wechatLoginCancel.addEventListener("click", closeWechatLogin);
    var wechatLoginBackdrop = byId("wechatLogin");
    if (wechatLoginBackdrop) wechatLoginBackdrop.addEventListener("click", function (event) {
      if (event.target === wechatLoginBackdrop) closeWechatLogin();
    });

    var searchForm = byId("searchForm");
    if (searchForm) searchForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveSearch();
    });
    var searchProviders = byId("searchProviders");
    if (searchProviders) searchProviders.addEventListener("click", function (event) {
      var target = event.target;
      if (!target || !target.getAttribute) return;
      var clearId = target.getAttribute("data-clear-search");
      var testId = target.getAttribute("data-test-search");
      if (clearId) clearSearchKey(clearId);
      else if (testId) testSearch(testId);
    });

    var traceReloadBtn = byId("traceReloadBtn");
    if (traceReloadBtn) traceReloadBtn.addEventListener("click", function () {
      void loadTraces().then(function () {
        return state.traceStreamId ? openTrace(state.traceStreamId) : undefined;
      });
    });
    var traceOpenBtn = byId("traceOpenBtn");
    if (traceOpenBtn) traceOpenBtn.addEventListener("click", function () {
      var input = byId("traceStream");
      if (input) void openTrace(input.value);
    });
    var traceStream = byId("traceStream");
    if (traceStream) traceStream.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") return;
      event.preventDefault();
      void openTrace(traceStream.value);
    });
    var traceChannel = byId("traceChannel");
    if (traceChannel) traceChannel.addEventListener("change", function () {
      if (!traceChannel.value) return;
      void openTrace(traceChannel.value);
    });
    var traceReveal = byId("traceReveal");
    if (traceReveal) traceReveal.addEventListener("change", function () {
      state.traceReveal = traceReveal.checked === true;
      if (state.traceStreamId) void openTrace(state.traceStreamId);
    });

    bindTraceTimeline();
    var traceWindowClear = byId("traceWindowClear");
    if (traceWindowClear) traceWindowClear.addEventListener("click", function () {
      hideTraceWindow();
    });

    var scheduleReloadBtn = byId("scheduleReloadBtn");
    if (scheduleReloadBtn) scheduleReloadBtn.addEventListener("click", function () {
      void loadSchedules();
    });
    var scheduleNewBtn = byId("scheduleNewBtn");
    if (scheduleNewBtn) scheduleNewBtn.addEventListener("click", function () {
      openScheduleForm(null);
    });
    var scheduleCancelBtn = byId("scheduleCancelBtn");
    if (scheduleCancelBtn) scheduleCancelBtn.addEventListener("click", closeScheduleForm);
    var scheduleForm = byId("scheduleForm");
    if (scheduleForm) scheduleForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveSchedule();
    });
    var scheduleRows = byId("scheduleRows");
    if (scheduleRows) scheduleRows.addEventListener("click", onScheduleRowClick);
    var scheduleRunsClose = byId("scheduleRunsClose");
    if (scheduleRunsClose) scheduleRunsClose.addEventListener("click", closeScheduleRuns);
    var scheduleRunsBodyEl = byId("scheduleRunsBody");
    if (scheduleRunsBodyEl) scheduleRunsBodyEl.addEventListener("click", function (event) {
      var button = event.target && event.target.closest ? event.target.closest("[data-run-trace]") : null;
      if (!button) return;
      openScheduleRunTrace(
        button.getAttribute("data-name") || "",
        button.getAttribute("data-runid") || "",
        button.getAttribute("data-stream") || "",
      );
    });
    var scheduleRunTraceClose = byId("scheduleRunTraceClose");
    if (scheduleRunTraceClose) scheduleRunTraceClose.addEventListener("click", function () {
      var card = byId("scheduleRunTraceCard");
      if (card) card.hidden = true;
    });

    var permForm = byId("permForm");
    if (permForm) permForm.addEventListener("submit", function (event) {
      event.preventDefault();
      savePermissions();
    });
    var permDirAddBtn = byId("permDirAddBtn");
    if (permDirAddBtn) permDirAddBtn.addEventListener("click", addPermissionDirectory);
    var permDirInput = byId("permDirInput");
    if (permDirInput) permDirInput.addEventListener("keydown", function (event) {
      // Enter adds a directory instead of submitting the whole form: the list is
      // built up entry by entry, so submitting halfway through loses nothing but
      // surprises people.
      if (event.key === "Enter") {
        event.preventDefault();
        addPermissionDirectory();
      }
    });
    var permDirs = byId("permDirs");
    if (permDirs) permDirs.addEventListener("click", onPermissionDirClick);
    var skillForm = byId("skillForm");
    if (skillForm) skillForm.addEventListener("submit", saveSkillForm);
    var skillList = byId("skillList");
    if (skillList) skillList.addEventListener("click", onSkillListClick);
    var piReloadBtn = byId("piReloadBtn");
    if (piReloadBtn) piReloadBtn.addEventListener("click", function () { loadPi(); });
    var piImportFocusBtn = byId("piImportFocusBtn");
    if (piImportFocusBtn) piImportFocusBtn.addEventListener("click", focusPiImport);
    var piList = byId("piList");
    if (piList) piList.addEventListener("click", onPiListClick);
    var piImportForm = byId("piImportForm");
    if (piImportForm) piImportForm.addEventListener("submit", importPi);
    var piInstallForm = byId("piInstallForm");
    if (piInstallForm) piInstallForm.addEventListener("submit", installPi);
    var piImportResetBtn = byId("piImportResetBtn");
    if (piImportResetBtn) piImportResetBtn.addEventListener("click", resetPiImportForm);
    var piDetailToggleBtn = byId("piDetailToggleBtn");
    if (piDetailToggleBtn) piDetailToggleBtn.addEventListener("click", function () {
      if (!state.piDetailData) return;
      setPiEnabled(state.piDetailData.name, !state.piDetailData.enabled);
    });
    var piDetailDeleteBtn = byId("piDetailDeleteBtn");
    if (piDetailDeleteBtn) piDetailDeleteBtn.addEventListener("click", function () {
      if (state.piDetailData) removePi(state.piDetailData.name);
    });
    var piDetailAdoptBtn = byId("piDetailAdoptBtn");
    if (piDetailAdoptBtn) piDetailAdoptBtn.addEventListener("click", adoptPi);
    var sessionReloadBtn = byId("sessionReloadBtn");
    if (sessionReloadBtn) sessionReloadBtn.addEventListener("click", function () { loadSessions(); });
    var sessionList = byId("sessionList");
    if (sessionList) sessionList.addEventListener("click", onSessionListClick);
    var sessionRebindForm = byId("sessionRebindForm");
    if (sessionRebindForm) sessionRebindForm.addEventListener("submit", saveSessionBind);
    var sessionUnbindBtn = byId("sessionUnbindBtn");
    if (sessionUnbindBtn) sessionUnbindBtn.addEventListener("click", function () {
      var surface = valueOf("sessionSurface");
      if (surface && window.confirm("解除 " + surface + " 的绑定？这个聊天会退回它自己的哈希会话。")) unbindSession(surface);
    });
    var sessionSurface = byId("sessionSurface");
    if (sessionSurface) sessionSurface.addEventListener("change", syncSessionTargetToSurface);
    var sessionNewForm = byId("sessionNewForm");
    if (sessionNewForm) sessionNewForm.addEventListener("submit", createSession);
    var sessionBindExistingBtn = byId("sessionBindExistingBtn");
    if (sessionBindExistingBtn) sessionBindExistingBtn.addEventListener("click", bindSelectedExisting);
    var skillReloadBtn = byId("skillReloadBtn");
    if (skillReloadBtn) skillReloadBtn.addEventListener("click", function () { loadSkills(); });
    var skillNewBtn = byId("skillNewBtn");
    if (skillNewBtn) skillNewBtn.addEventListener("click", function () {
      var form = byId("skillFormCard");
      if (form && form.scrollIntoView) form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      resetSkillForm();
      var input = byId("skillName");
      if (input) input.focus();
    });
    var skillResetBtn = byId("skillResetBtn");
    if (skillResetBtn) skillResetBtn.addEventListener("click", resetSkillForm);
    var skillEditBtn = byId("skillEditBtn");
    if (skillEditBtn) skillEditBtn.addEventListener("click", function () {
      if (state.skillDetail) editSkill(state.skillDetail);
    });
    var skillDeleteBtn = byId("skillDeleteBtn");
    if (skillDeleteBtn) skillDeleteBtn.addEventListener("click", function () {
      if (state.skillDetail) removeSkill(state.skillDetail);
    });
    var memoryReloadBtn = byId("memoryReloadBtn");
    if (memoryReloadBtn) memoryReloadBtn.addEventListener("click", function () { loadMemory(); });
    var memoryNewBtn = byId("memoryNewBtn");
    if (memoryNewBtn) memoryNewBtn.addEventListener("click", function () {
      var form = byId("memoryFormCard");
      if (form && form.scrollIntoView) form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      resetMemoryForm();
      var input = byId("memoryText");
      if (input) input.focus();
    });
    var memoryResetBtn = byId("memoryResetBtn");
    if (memoryResetBtn) memoryResetBtn.addEventListener("click", resetMemoryForm);
    var memoryForm = byId("memoryForm");
    if (memoryForm) memoryForm.addEventListener("submit", saveMemoryForm);
    var memoryList = byId("memoryList");
    if (memoryList) memoryList.addEventListener("click", onMemoryListClick);
    var memoryProfileSave = byId("memoryProfileSave");
    if (memoryProfileSave) memoryProfileSave.addEventListener("click", saveMemoryProfile);

    var mcpForm = byId("mcpForm");
    if (mcpForm) mcpForm.addEventListener("submit", saveMcpForm);
    var mcpList = byId("mcpList");
    if (mcpList) mcpList.addEventListener("click", onMcpListClick);
    var mcpResetBtn = byId("mcpResetBtn");
    if (mcpResetBtn) mcpResetBtn.addEventListener("click", function (event) {
      event.preventDefault();
      resetMcpForm();
    });
    var mcpReloadBtn = byId("mcpReloadBtn");
    if (mcpReloadBtn) mcpReloadBtn.addEventListener("click", function (event) {
      event.preventDefault();
      loadMcp();
    });

    var permReloadBtn = byId("permReloadBtn");
    if (permReloadBtn) permReloadBtn.addEventListener("click", function () {
      loadPermissions();
    });
    var approvalList = byId("approvalList");
    if (approvalList) approvalList.addEventListener("click", onApprovalClick);

    var logForm = byId("logForm");
    if (logForm) logForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveSystem();
    });

    var contextForm = byId("contextForm");
    if (contextForm) contextForm.addEventListener("submit", function (event) {
      event.preventDefault();
      saveContextWindow();
    });

    var personaForm = byId("personaForm");
    if (personaForm) personaForm.addEventListener("submit", function (event) {
      event.preventDefault();
      savePersona();
    });

    var fileSelect = byId("fileSelect");
    if (fileSelect) fileSelect.addEventListener("change", function () {
      state.filePath = fileSelect.value || ".steve/.env";
      loadSelectedFile();
    });
    var fileReveal = byId("fileReveal");
    if (fileReveal) fileReveal.addEventListener("change", function () {
      state.fileReveal = !!fileReveal.checked;
      loadSelectedFile();
    });
    var fileReloadBtn = byId("fileReloadBtn");
    if (fileReloadBtn) fileReloadBtn.addEventListener("click", loadSelectedFile);

    var modelBannerBtn = byId("modelBannerBtn");
    if (modelBannerBtn) modelBannerBtn.addEventListener("click", function () {
      location.hash = "#providers";
    });
    var restartBannerBtn = byId("restartBannerBtn");
    if (restartBannerBtn) restartBannerBtn.addEventListener("click", function () {
      restartService(this);
    });
    var restartDangerBtn = byId("restartDangerBtn");
    if (restartDangerBtn) restartDangerBtn.addEventListener("click", function () {
      restartService(this);
    });
    var clearTokenBtn = byId("clearTokenBtn");
    if (clearTokenBtn) clearTokenBtn.addEventListener("click", clearToken);

    window.addEventListener("hashchange", applyRoute);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && state.token) pollOverview();
    });

    // One delegated listener drives the specular highlight on every glass
    // surface, including cards rendered after this wiring runs.
    var glassFrame = 0;
    var glassTarget = null;
    var glassX = 0;
    var glassY = 0;
    document.addEventListener("pointermove", function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var surface = target.closest(".topbar, .modal, .login-card, .card");
      if (!surface) return;
      glassTarget = surface;
      glassX = event.clientX;
      glassY = event.clientY;
      if (glassFrame) return;
      glassFrame = window.requestAnimationFrame(function () {
        glassFrame = 0;
        var el = glassTarget;
        if (!el) return;
        var rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        el.style.setProperty("--mx", ((glassX - rect.left) / rect.width * 100) + "%");
        el.style.setProperty("--my", ((glassY - rect.top) / rect.height * 100) + "%");
      });
    }, { passive: true });
  }

  function boot() {
    try {
      state.token = localStorage.getItem(TOKEN_KEY) || "";
    } catch (error) {
      state.token = "";
    }
    var fileSelect = byId("fileSelect");
    if (fileSelect) state.filePath = fileSelect.value || state.filePath;
    applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light", false);
    wireEvents();
    if (!location.hash) {
      try {
        history.replaceState(null, "", "#overview");
      } catch (error) {
        location.hash = "#overview";
      }
    }
    if (!state.token) {
      applyRoute();
      showLogin("请输入管理后台 Token 以开始。");
    } else {
      applyRoute();
    }
    setInterval(tickUptime, 1000);
    setInterval(pollOverview, 5000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
</script>
</body>
</html>
`;
