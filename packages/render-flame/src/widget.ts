// Browser-safe flame widget script (contracts §5.7, §5.8). Registers window.miravizWidgets.flame.
// Data reaches the DOM only through textContent and setAttribute with fixed attribute names. No innerHTML, no
// network. The script must not contain a script-closing or comment-opening sequence (checked in the html build).
// The colour rules mirror src/svg.ts (FNV-1a palette index, diverging scale, 0.5 px culling); keep them in step.
export const FLAME_WIDGET_JS: string = String.raw`(function(){
var NS="http://www.w3.org/2000/svg",MINW=0.5,MAXN=5000;
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function sv(t,a){var e=document.createElementNS(NS,t);for(var k in a)e.setAttribute(k,String(a[k]));return e}
function clear(e){while(e.firstChild)e.removeChild(e.firstChild)}
function fnv(s){var b=new TextEncoder().encode(s),h=2166136261;for(var i=0;i<b.length;i++){h^=b[i];h=Math.imul(h,16777619)>>>0}return h>>>0}
function ch(h,i){return parseInt(h.substr(1+2*i,2),16)}
function mix(a,b,t){var o="#";for(var i=0;i<3;i++){var v=Math.round(ch(a,i)+(ch(b,i)-ch(a,i))*t);o+=(v<16?"0":"")+v.toString(16)}return o}
function ink(f){return 0.299*ch(f,0)+0.587*ch(f,1)+0.114*ch(f,2)>140?"#1a1a1a":"#ffffff"}
function num(x){var s=String(Number(x.toPrecision(3)));return s.indexOf("e")<0?s:String(Math.round(x))}
function steps(v,st){var i=0;while(i<st.length-1&&v>=st[i][1]){v/=st[i][1];i++}return num(v)+st[i][0]}
var TIME=[[" ns",1000],[" µs",1000],[" ms",1000],[" s",60],[" min",60],[" h",1e9]];
var IEC=[[" B",1024],[" KiB",1024],[" MiB",1024],[" GiB",1024],[" TiB",1e9]];
var SI=[["",1000],["k",1000],["M",1000],["G",1000],["T",1e9]];
function fmt(v,u){var s=v<0?"-":"",a=Math.abs(v);return s+steps(a,u==="cpu-ns"?TIME:u==="bytes"?IEC:SI)}
var w=window;
w.miravizWidgets=w.miravizWidgets||{};
w.miravizWidgets.flame=function(host,data,config,tokens){
var d=data&&data.widget;
if(!d||!d.nodes||!d.nodes.length)return;
var nm=d.names,N=d.nodes,n=N.length,diff=d.diff,unit=d.unit;
var dep=[],tot=[],slf=[],bt=[],low=[],par=[],end=[],st=[],maxd=0,i;
for(i=0;i<n;i++){
var r=N[i];dep[i]=r[1];tot[i]=r[2];slf[i]=r[3];bt[i]=diff?r[4]:0;low[i]=String(nm[r[0]]).toLowerCase();
if(dep[i]>maxd)maxd=dep[i];
while(st.length&&dep[st[st.length-1]]>=dep[i])end[st.pop()]=i;
par[i]=st.length?st[st.length-1]:-1;st.push(i)}
while(st.length)end[st.pop()]=n;
var T=tokens,rh=T.size.flameRowHeight,fs=T.font.sizeSmall,zoom=0,q="";
function fill(i){
if(!diff)return T.flame[fnv(String(nm[N[i][0]]))%T.flame.length];
var a=d.totals.value>0?tot[i]/d.totals.value:0,bs=d.totals.baseline||0,b=bs>0?bt[i]/bs:0;
var x=Math.max(-1,Math.min(1,(a-b)/0.1)),v=T.diverging;
return x>=0?mix(v.neutral,v.positive,x):mix(v.neutral,v.negative,-x)}
function label(s,wd){var m=Math.floor((wd-4)/(0.6*fs));if(m<1)return "";var c=Array.from(s);if(c.length<=m)return s;return m<2?"":c.slice(0,m-1).join("")+"…"}
var bar=el("div","mv-flame-bar"),box=el("input"),sum=el("span","mv-flame-sum"),info=el("div","mv-flame-info"),holder=el("div","mv-flame-chart");
box.setAttribute("type","search");box.setAttribute("placeholder","search frames");box.setAttribute("aria-label","search frames");
bar.appendChild(box);bar.appendChild(sum);host.appendChild(bar);host.appendChild(info);host.appendChild(holder);
function detail(i){
var t=nm[N[i][0]]+" · "+fmt(tot[i],unit)+" ("+num(tot[0]>0?tot[i]/tot[0]*100:0)+"%) · self "+fmt(slf[i],unit);
if(diff)t+=" · baseline "+fmt(bt[i],unit);
info.textContent=t}
function summary(){
if(q===""){sum.textContent="";return}
var s=0,c=0,j=0;
while(j<n){if(low[j].indexOf(q)>=0){s+=tot[j];c++;j=end[j]}else j++}
sum.textContent=c+" match"+(c===1?"":"es")+" · "+num(tot[0]>0?s/tot[0]*100:0)+"% of total"}
function draw(){
clear(holder);
var W=Math.max(200,holder.clientWidth||host.clientWidth||800),svg=sv("svg",{width:W,height:(maxd+1)*rh,viewBox:"0 0 "+W+" "+((maxd+1)*rh),role:"img"});
var xs=[],nx=[],cnt=0,anc=[],p,j;
function frame(i,x,wd,dim){
if(cnt>=MAXN||wd<MINW)return;cnt++;
var f=fill(i),hit=q!==""&&low[i].indexOf(q)>=0;
var rc=sv("rect",{x:x,y:dep[i]*rh,width:wd,height:rh,fill:f,stroke:hit?T.color.accent:T.color.background,"stroke-width":hit?2:1,"data-i":i});
if(dim)rc.setAttribute("opacity","0.55");
svg.appendChild(rc);
var s=label(String(nm[N[i][0]]),wd);
if(s!==""){var tx=sv("text",{x:x+3,y:dep[i]*rh+rh/2+fs*0.35,"font-family":T.font.sans,"font-size":fs,fill:ink(f),"pointer-events":"none"});tx.textContent=s;svg.appendChild(tx)}}
for(p=par[zoom];p>=0;p=par[p])anc.push(p);
for(j=anc.length-1;j>=0;j--)frame(anc[j],0,W,true);
var sc=tot[zoom]>0?W/tot[zoom]:0;
xs[zoom]=0;nx[zoom]=0;frame(zoom,0,W,false);
for(j=zoom+1;j<end[zoom];j++){
var pp=par[j],x=nx[pp],wd=tot[j]*sc;nx[pp]+=wd;xs[j]=x;nx[j]=x;frame(j,x,wd,false)}
function pick(e){var t=e.target,v=t&&t.getAttribute?t.getAttribute("data-i"):null;return v===null?-1:Number(v)}
svg.addEventListener("mouseover",function(e){var k=pick(e);if(k>=0)detail(k)});
svg.addEventListener("click",function(e){var k=pick(e);if(k>=0){zoom=k;draw()}});
holder.appendChild(svg);summary()}
box.addEventListener("input",function(){q=String(box.value||"").trim().toLowerCase();draw()});
detail(0);draw()};
})();`;
