// Browser-safe (no Node APIs). The inlined waterfall widget (contracts §5.8): registers
// window.miravizWidgets.waterfall(el, data, config, tokens). Data reaches the DOM only through textContent,
// createElement and setAttribute with fixed attribute names (never innerHTML, on*, href or src). Notices are
// rendered by the page shell (D-28), not here. The source has no backtick, "${", "</script" or "<!--".
export const WATERFALL_WIDGET_JS: string = String.raw`(function(){
var w=window;w.miravizWidgets=w.miravizWidgets||{};
w.miravizWidgets.waterfall=function(el,data,config,tokens){
var doc=el.ownerDocument;
var wf=data&&data.widget;
var c=tokens&&tokens.color||{};
var pal=tokens&&tokens.palette||["#2563eb"];
var mono=tokens&&tokens.font&&tokens.font.mono||"monospace";
var small=Number(tokens&&tokens.font&&tokens.font.sizeSmall||12)|0;
var rowH=tokens&&tokens.size&&tokens.size.waterfallRowHeight||20;
function mk(tag,style,text){var e=doc.createElement(tag);if(style)e.setAttribute("style",style);if(text!==undefined&&text!==null)e.textContent=String(text);return e}
function fmt(us){
function sig(v){var s=String(Number(v.toPrecision(3)));return s}
if(us<1)return sig(us*1000)+" ns";
if(us<1000)return sig(us)+" \u00b5s";
if(us<1e6)return sig(us/1000)+" ms";
if(us<6e7)return sig(us/1e6)+" s";
if(us<3.6e9)return sig(us/6e7)+" min";
return sig(us/3.6e9)+" h"}
el.replaceChildren();
var root=mk("div","font-size:"+small+"px;color:"+(c.text||"inherit"));
el.appendChild(root);
if(!wf||!wf.spans||wf.spans.length===0){root.appendChild(mk("p","margin:4px 0;color:"+(c.textMuted||"inherit"),"no spans"));return}
var spans=wf.spans;var n=spans.length;
var hasKids=[];var i;
for(i=0;i<n;i++)hasKids.push(false);
for(i=0;i<n;i++){var p=spans[i].parent;if(p>=0&&p<n)hasKids[p]=true}
var collapsed={};var selected=-1;
var head=mk("div","display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 6px");
var tc=Number(wf.traceCount)|0;
if(tc>1)head.appendChild(mk("span","font-weight:600","trace 1 of "+tc));
head.appendChild(mk("span","font-family:"+mono,"trace "+wf.traceId));
head.appendChild(mk("span","color:"+(c.textMuted||"inherit"),n+" spans \u00b7 "+fmt(wf.durationUs)));
var bAll=mk("button","",  "Expand all");var bNone=mk("button","","Collapse all");
head.appendChild(bAll);head.appendChild(bNone);
root.appendChild(head);
var legend=mk("div","display:flex;flex-wrap:wrap;gap:10px;margin:0 0 6px");
for(i=0;i<wf.services.length;i++){
var item=mk("span","display:inline-flex;align-items:center;gap:4px");
item.appendChild(mk("span","display:inline-block;width:10px;height:10px;border-radius:2px;background:"+pal[i%pal.length]));
item.appendChild(mk("span","",wf.services[i]===""?"(unknown)":wf.services[i]));
legend.appendChild(item)}
root.appendChild(legend);
var detail=mk("div","margin:0 0 6px;padding:6px 8px;border:1px solid "+(c.border||"#ccc")+";border-radius:4px;display:none");
root.appendChild(detail);
var list=mk("div","border-top:1px solid "+(c.border||"#ccc"));
root.appendChild(list);
function showDetail(s){
detail.replaceChildren();
if(!s){detail.setAttribute("style","display:none");return}
detail.setAttribute("style","margin:0 0 6px;padding:6px 8px;border:1px solid "+(c.border||"#ccc")+";border-radius:4px");
var svc=wf.services[s.service];
detail.appendChild(mk("div","font-weight:600",s.name));
detail.appendChild(mk("div","color:"+(c.textMuted||"inherit"),(svc===""?"(unknown)":svc)+" \u00b7 "+s.status+" \u00b7 start +"+fmt(s.startUs)+" \u00b7 duration "+fmt(s.durationUs)+(s.critical?" \u00b7 critical path":"")));
detail.appendChild(mk("div","font-family:"+mono,"span "+s.id));
if(s.attrs.length===0)detail.appendChild(mk("div","color:"+(c.textMuted||"inherit"),"no attributes"));
for(var k=0;k<s.attrs.length;k++)detail.appendChild(mk("div","font-family:"+mono+";word-break:break-all",s.attrs[k][0]+" = "+s.attrs[k][1]))}
function render(){
list.replaceChildren();
var skip=-1;
for(var j=0;j<n;j++){
var s=spans[j];
if(skip>=0){if(s.depth>skip)continue;skip=-1}
if(collapsed[j]&&hasKids[j])skip=s.depth;
list.appendChild(row(j,s))}}
function row(j,s){
var r=mk("div","display:flex;align-items:center;height:"+(Number(rowH)|0)+"px;"+(j===selected?"background:"+(c.surface||"transparent")+";":"")+"cursor:pointer");
r.setAttribute("title",s.name+" \u00b7 "+fmt(s.durationUs));
r.setAttribute("role","row");
var lab=mk("div","display:flex;align-items:center;flex:0 0 36%;min-width:0;overflow:hidden;white-space:nowrap;padding-left:"+Math.min((Number(s.depth)|0)*12,240)+"px;"+(s.status==="error"?"color:"+(c.error||"inherit")+";":""));
var tog=mk("span","display:inline-block;width:14px;flex:0 0 14px;text-align:center",hasKids[j]?(collapsed[j]?"\u25b8":"\u25be"):"");
if(hasKids[j]){tog.setAttribute("role","button");tog.setAttribute("aria-expanded",collapsed[j]?"false":"true");
tog.addEventListener("click",function(ev){if(ev&&ev.stopPropagation)ev.stopPropagation();collapsed[j]=!collapsed[j];render()})}
lab.appendChild(tog);
lab.appendChild(mk("span","overflow:hidden;text-overflow:ellipsis",s.name));
r.appendChild(lab);
var bars=mk("div","position:relative;flex:1 1 auto;height:"+((Number(rowH)|0)-6)+"px");
var d=wf.durationUs>0?wf.durationUs:1;
var left=Math.min(100,Math.max(0,s.startUs/d*100));
var wid=Math.max(0.2,Math.min(100-left,s.durationUs/d*100));
var bar=mk("div","position:absolute;top:0;bottom:0;border-radius:2px;left:"+left.toFixed(3)+"%;width:"+wid.toFixed(3)+"%;background:"+pal[(Number(s.service)|0)%pal.length]+(s.critical?";outline:2px solid "+(c.criticalPath||"#bc4c00"):""));
bars.appendChild(bar);
r.appendChild(bars);
r.appendChild(mk("div","flex:0 0 64px;text-align:right;color:"+(c.textMuted||"inherit"),fmt(s.durationUs)));
r.addEventListener("click",function(){selected=selected===j?-1:j;showDetail(selected>=0?spans[selected]:null);render()});
return r}
bAll.addEventListener("click",function(){collapsed={};render()});
bNone.addEventListener("click",function(){for(var q=0;q<n;q++)if(hasKids[q]&&spans[q].depth>=0)collapsed[q]=true;render()});
render()
}})();`;
