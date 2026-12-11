/**
 * The player's stylesheet, inside its shadow root. Everything is drawn from four colours (--sp-s surface, --sp-t
 * text, --sp-a accent, --sp-oa on-accent, set by lib/theme.ts); muted text, hairlines and tints are mixed from them.
 * The layouts answer to the width of the element (container queries), never to the browser window: the same
 * element sits in a page, a popup, a sidebar or an article.
 */
export const STYLES = /* css */ `
:host{display:block;container-type:inline-size;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  -webkit-font-smoothing:antialiased;text-align:left;line-height:1.3;
  --muted:color-mix(in srgb,var(--sp-t) 62%,var(--sp-s));--line:color-mix(in srgb,var(--sp-t) 12%,var(--sp-s));
  --soft:color-mix(in srgb,var(--sp-t) 7%,var(--sp-s));--raised:color-mix(in srgb,var(--sp-t) 3%,var(--sp-s))}
:host([hidden]){display:none}
*{box-sizing:border-box;margin:0;padding:0}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
a{color:inherit;text-decoration:none}
svg{width:1em;height:1em;display:block;flex:none}
img{display:block}
:focus-visible{outline:2px solid var(--sp-a);outline-offset:2px}
[hidden]{display:none!important}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

/* Shared pieces */
.play{flex:none;display:grid;place-items:center;border-radius:50%;background:var(--sp-a);color:var(--sp-oa);
  box-shadow:0 6px 16px color-mix(in srgb,var(--sp-a) 35%,transparent);transition:transform .12s}
.play:hover{transform:scale(1.05)}
.play:active{transform:scale(.96)}
.badge{flex:none;display:inline-flex;align-items:center;gap:6px;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.dot{width:6px;height:6px;border-radius:50%;background:var(--sp-a)}
.off .dot{background:var(--muted)}
.cover{position:relative;overflow:hidden;background:var(--soft);color:var(--muted);display:grid;place-items:center}
.cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.eq{display:none;align-items:flex-end;gap:1.5px;height:9px;margin-right:6px}
.eq i{width:2px;background:var(--sp-a);border-radius:1px;height:30%}
.on .eq{display:inline-flex}
.on .eq i{animation:eq .9s ease-in-out infinite}
.on .eq i:nth-child(2){animation-delay:-.3s}
.on .eq i:nth-child(3){animation-delay:-.6s}
@keyframes eq{0%,100%{height:30%}50%{height:100%}}
.vol{display:flex;align-items:center;gap:10px;min-width:0}
.vol button{font-size:20px;padding:4px;border-radius:6px}
input[type=range]{-webkit-appearance:none;appearance:none;flex:1;min-width:0;height:20px;background:none;cursor:pointer;--v:100%}
input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:3px;
  background:linear-gradient(to right,var(--muted) var(--v),var(--line) var(--v))}
input[type=range]::-moz-range-track{height:6px;border-radius:3px;background:var(--line)}
input[type=range]::-moz-range-progress{height:6px;border-radius:3px;background:var(--muted)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;margin-top:-5px;border-radius:50%;
  background:var(--sp-s);border:1px solid var(--line);box-shadow:0 1px 3px rgb(0 0 0/.25)}
input[type=range]::-moz-range-thumb{width:14px;height:14px;border-radius:50%;background:var(--sp-s);border:1px solid var(--line)}
.note{font-size:12px;color:var(--muted)}
.note.err{color:var(--sp-a)}

/* ---- Window (card) ---- */
.card{color:var(--sp-t);background:var(--sp-s);border-radius:24px;padding:20px;max-width:400px;margin:0 auto;
  box-shadow:0 12px 40px rgb(0 0 0/.12),0 1px 3px rgb(0 0 0/.08);display:grid;gap:16px}
.card .head{display:flex;align-items:center;gap:12px;min-width:0}
.card .logo{flex:none;width:36px;height:36px;border-radius:9px;background:var(--soft);overflow:hidden}
.logo:empty{display:none}
.card .logo img{width:100%;height:100%;object-fit:cover}
.card .names{flex:1;min-width:0}
.card .name{font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card .desc{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card .badge{background:var(--soft);border-radius:999px;padding:6px 10px}
.card .cover{aspect-ratio:1;border-radius:16px;font-size:12px}
.card .body{display:grid;gap:14px;min-width:0}
.card .kind{display:flex;align-items:center;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.card .artist{font-size:14px;color:var(--muted);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card .title{font-size:20px;font-weight:800;letter-spacing:-.01em;line-height:1.25;margin-top:4px;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;line-clamp:3;overflow:hidden;overflow-wrap:anywhere}
.card hr{border:0;border-top:1px solid var(--line)}
.card .transport{display:flex;align-items:center;gap:16px}
.card .play{width:60px;height:60px;font-size:26px}
.card .vol{flex:1}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;border:1px solid var(--line);border-radius:999px;
  padding:7px 12px;font-size:12px;font-weight:600}
.chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip svg{font-size:14px}
.chip:hover{background:var(--soft)}
.card .foot{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px}
.social{display:flex;gap:4px;color:var(--muted)}
.social a{display:grid;place-items:center;width:32px;height:32px;border-radius:8px;font-size:18px}
.social a:hover{color:var(--sp-t);background:var(--soft)}
.seg{display:inline-flex;background:var(--soft);border-radius:999px;padding:3px;margin-left:auto}
.seg button{border-radius:999px;padding:6px 14px;font-size:12px;font-weight:600;color:var(--muted)}
.seg button[aria-pressed=true]{background:var(--sp-s);color:var(--sp-t);box-shadow:0 1px 3px rgb(0 0 0/.15)}
.page-foot{text-align:center;font-size:11px;margin-top:14px;color:color-mix(in srgb,var(--sp-t) 55%,transparent)}
@container (max-width:359px){
  .card{padding:14px;gap:12px;border-radius:20px}
  .card .title{font-size:17px}
  .card .play{width:50px;height:50px;font-size:22px}
  .card .transport{gap:12px}
}
@container (min-width:640px){
  .card{max-width:880px;grid-template-columns:minmax(0,5fr) minmax(0,8fr);grid-template-areas:"cover head" "cover body";
    grid-template-rows:auto 1fr;column-gap:28px;align-items:start}
  .card .head{grid-area:head}
  .card .cover{grid-area:cover}
  .card .body{grid-area:body}
  .card .title{font-size:24px}
}

/* ---- Bar (embed) ---- */
.bar{position:relative;color:var(--sp-t);background:var(--sp-s);border-radius:16px;padding:12px;display:flex;align-items:center;gap:14px;
  box-shadow:0 6px 20px rgb(0 0 0/.18);min-height:80px}
.bar .cover{flex:none;width:56px;height:56px;border-radius:10px;font-size:10px;background:var(--soft)}
.bar .info{flex:1;min-width:0}
.bar .station{display:flex;align-items:center;gap:8px;font-size:11px;font-weight:600;color:var(--muted);min-width:0}
.bar .station .logo{flex:none;width:14px;height:14px;border-radius:3px;background:var(--line);overflow:hidden}
.bar .station .logo img{width:100%;height:100%;object-fit:cover}
.bar .station .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar .badge{font-size:9px;gap:5px}
.bar .dot{width:5px;height:5px}
.bar .scroll{overflow:hidden;white-space:nowrap;margin-top:2px;
  -webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}
.bar .title{display:inline-block;font-size:15px;font-weight:700;padding-right:28px}
.bar .scroll.long:hover .title,.bar .scroll.long:focus-within .title{animation:slide var(--dur,8s) linear infinite alternate}
@keyframes slide{0%,12%{transform:none}88%,100%{transform:translateX(var(--shift,0))}}
.bar .artist{font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
.bar .vol{flex:none;width:150px}
.bar input[type=range]::-webkit-slider-thumb{background:var(--sp-t);border-color:var(--sp-t)}
.bar input[type=range]::-moz-range-thumb{background:var(--sp-t);border-color:var(--sp-t)}
.bar .pill{flex:none;border:1px solid var(--line);border-radius:999px;padding:6px 11px;font-size:10px;font-weight:700;letter-spacing:.08em;
  text-transform:uppercase;color:var(--muted)}
.bar .pill:hover,.bar .more:hover{color:var(--sp-t);background:var(--soft)}
.bar .more{flex:none;width:32px;height:32px;display:grid;place-items:center;border-radius:8px;font-size:20px;color:var(--muted)}
.bar .play{width:48px;height:48px;font-size:22px}
.menu{position:absolute;z-index:10;top:calc(100% + 6px);right:12px;min-width:210px;max-width:min(280px,calc(100% - 24px));
  background:var(--sp-s);color:var(--sp-t);border:1px solid var(--line);border-radius:12px;padding:6px;box-shadow:0 12px 32px rgb(0 0 0/.3)}
.menu a.row{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;font-size:13px;font-weight:600}
.menu a.row span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.menu a.row svg{font-size:16px}
.menu a.row svg:last-child{font-size:12px;color:var(--muted)}
.menu a.row:hover{background:var(--soft)}
.menu .social{border-top:1px solid var(--line);margin-top:6px;padding:6px 2px 0}
.menu .social:first-child{border:0;margin:0;padding-top:0}
@container (max-width:639px){.bar .vol input{display:none}.bar .vol{width:auto}}
@container (max-width:479px){
  .bar{min-height:68px;padding:8px;gap:10px;border-radius:14px}
  .bar .cover{width:52px;height:52px}
  .bar .station,.bar .vol{display:none}
  .bar .play{width:42px;height:42px;font-size:20px}
  .bar .title{font-size:14px}
}
@container (max-width:299px){.bar .pill{display:none}}
@media (prefers-reduced-motion:reduce){.on .eq i,.bar .scroll.long:hover .title{animation:none}.play{transition:none}}
`;
