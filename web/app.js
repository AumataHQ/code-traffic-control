const $=s=>document.querySelector(s), calm=matchMedia('(prefers-reduced-motion: reduce)');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const clock=m=>{m=((Math.floor(m)%1440)+1440)%1440;const h=Math.floor(m/60);return (h%12||12)+':'+String(m%60).padStart(2,'0')+(h<12?' AM':' PM')};
const day=m=>new Date(day0+m*6e4).toLocaleDateString([],{weekday:'short'}), when=m=>m<0?day(m)+' '+clock(m):clock(m);
const WORD={air:'BUILDING',check:'CHECKS',line:'WAITING',hold:'NEEDS YOU',land:'LANDED',stop:'STOPPED'};
const NOW={air:'Building',check:'In checks',line:'Waiting',hold:'Waiting for you',land:'Landed',stop:'Stopped'};
const SAY={air:'building',check:'in checks',line:'waiting',hold:'needs you',land:'landed',stop:'stopped'};
const midnight=()=>new Date().setHours(0,0,0,0);
// every flight the tower knows about, and the machines it hears from. Times are minutes since midnight here.
const raw=new Map(), P={}, GRACE=15; // due is the ETA now. Early and late are judged by the first one: more than 15 minutes before it, or past the time the tower counts as late
let day0=midnight(),skew=0,F=[],by={},side={machines:[],fuel:[],dark:[],github:{ok:true}},linked=false,ready=false;
let t=(Date.now()-day0)/6e4,sel={k:'home'},boardAll=false,view='tower',sig='';
const phase=(f,at=t)=>{let r=null;for(const p of f.ph)if(p[0]<=at+.05)r=p;return r||f.ph[0]};
let CLASH=[];const up=s=>!!s&&s[1]!=='land'&&s[1]!=='stop';
const span=m=>{m=Math.max(0,Math.floor(m));return m<1?'under a minute':m<60?m+' min':m<1440?Math.floor(m/60)+' h'+(m%60?' '+m%60+' min':''):Math.floor(m/1440)+(m<2880?' day':' days')};
const took=f=>{const m=phase(f)[0]-begun(f);return m<1?'1 min':span(m)};
const aloft=f=>f.ph[0][0], begun=f=>(f.ph.find(p=>p[1]==='air')||f.ph[0])[0];
const late=(f,s=phase(f))=>!!(f.late&&up(s)&&s[1]!=='hold'&&!f.stale&&t>f.late), gap=(f,s)=>f.first?Math.floor(f.first)-Math.floor(s[0]):null, over=(f,s)=>s[0]>f.late&&gap(f,s)<-GRACE;
const off=(f,s=phase(f))=>{const d=gap(f,s);return d===null?'':d>GRACE?span(d)+' early':over(f,s)?span(-d)+' late':'on time'};
const arrival=(f,s=phase(f))=>{
 if(s[1]==='land'){const d=gap(f,s);return d===null?'Landed '+when(s[0]):(d>GRACE?'<span class="er">Early</span>':over(f,s)?'<span class="lt">Late</span>':'On time')+', landed '+when(s[0])}
 if(s[1]==='stop')return 'Stopped '+when(s[0]);if(s[1]==='hold')return 'Waiting for you, '+span(t-s[0]);
 return (late(f,s)?'<span class="lt">Late</span>, '+(f.due?'now ':''):'')+(f.due?'ETA '+when(f.due):f.first?'ETA not known':'ETA not known yet')};
const FROM={'this session':n=>`its last ${n} turns`,'this agent on this project':n=>`${n} past jobs by this agent on this project`,'this agent on any project':n=>`${n} past jobs by this agent`,'any agent':n=>`${n} past jobs by any agent`,'pull requests in this project':n=>`${n} past pull requests in this project`,'pull requests in any project':n=>`${n} past pull requests`};
const same=(a,b)=>Math.floor(a)===Math.floor(b), firstly=f=>'The first ETA was '+when(f.first)+'.';
const why=(f,s=phase(f))=>{
 if(s[1]==='hold')return f.first?'The clock stops while it waits for you.':'';if(s[1]==='stop')return '';
 if(s[1]==='land'){if(!f.first)return '';const o=off(f,s),d=gap(f,s);return (o==='on time'?'On time.':o[0].toUpperCase()+o.slice(1)+'.')+' '+firstly(f)+(o==='on time'&&d<-GRACE?' Work like this often takes that long.':'')}
 if(!f.first)return !f.ph.some(p=>p[1]==='air')&&f.on?'It gets an ETA when it takes off.':'There isn’t enough past work like this to go on yet.';
 const was=f.due&&same(f.due,f.first)?'':firstly(f)+' ';
 if(!f.due)return (late(f,s)?'It’s taking longer than most work like this. ':'')+was+'It has run longer than nearly all past work, so there’s nothing to judge it by.';
 return (late(f,s)?'It’s taking longer than most work like this. ':'')+was+(t>f.due?'Due any minute. ':f.slow&&!same(f.slow,f.due)?'About 5 in 6 like it are done by '+when(f.slow)+'. ':'')+'Based on '+(FROM[f.basis?.[0]]?.(f.basis[1])||'past work')+(was?' that ran at least this long':'')+'.'};
const holding=()=>F.filter(f=>phase(f)[1]==='hold').sort((a,b)=>phase(a)[0]-phase(b)[0]);

// ---- the scope. Three zones: building outside, waiting in the middle, checks inside, then the center.
// Inside its ring a plane starts at the outer line and reaches the inner line at its ETA. If the ETA moves back it waits where it is, so it never flies outward. It can't cross into the next ring before that stage starts.
// Planes shrink as the scope fills, so 100 fit.
const ZONE=[[.67,1],[.4,.67],[.14,.4]], SOLO=[.84,.54,.285], TURN=[64,50,34], CORE=.14, cv=$('#cv'), cx2=cv.getContext('2d'), base=$('#base'), beam=$('#beam'), layer=$('#planes');
const TAU=Math.PI*2, wrap=a=>((a+Math.PI)%TAU+TAU)%TAU-Math.PI, wrap2=a=>(a%TAU+TAU)%TAU, css=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const COL={you:css('--you'),care:css('--clash')};
let wall=false,corn=false,W=0,H=0,R=0,cx=0,cy=0,size=1,aim=1,rot=[0,1.1,2.2],flow=1,hover=null,pulse={k:99,c:'#fff'},beat=0;
const pl={}, lights=[];let sweep=-Math.PI/2,down=null,pills=[],walls=null; // planes, takeoffs at the edge, where the sweep points, and the last one to touch down
// a jet seen from above, pointing right. The small one is stouter, so it still reads as a plane when a hundred are up
const JET='M13 0C13 1.2 11.4 2 9.4 2H4.4L-3.8 11.6H-6.6L-2.6 1.9-8.2 1.5-10.8 5H-12.6L-11.5 0-12.6-5H-10.8L-8.2-1.5-2.6-1.9-6.6-11.6H-3.8L4.4-2H9.4C11.4-2 13-1.2 13 0Z', STUB='M13 0C13 1.8 11 2.9 9 2.9H5.4L-2.6 11.6H-8L-4 2.7-7.8 2.4-10 6.4H-13.4L-11.8 0-13.4-6.4H-10L-7.8-2.4-4-2.7-8-11.6H-2.6L5.4-2.9H9C11-2.9 13-1.8 13 0Z', jet=new Path2D(JET), stub=new Path2D(STUB);
const plane=(g,x,y,a,s,c,hollow)=>{const p=s<.85?stub:jet;g.save();g.translate(x,y);g.rotate(a);g.scale(s,s);if(hollow){g.strokeStyle=c;g.lineWidth=1.3;g.stroke(p)}else{g.fillStyle=c;g.fill(p)}g.restore()};
// a soft light in a project's color, drawn once and reused
const HALO={}, halo=c=>{if(HALO[c])return HALO[c];const e=document.createElement('canvas');e.width=e.height=96;const g=e.getContext('2d'),r=g.createRadialGradient(48,48,0,48,48,48);r.addColorStop(0,c);r.addColorStop(1,'transparent');g.fillStyle=r;g.fillRect(0,0,96,96);return HALO[c]=e};
// on a wall the words on the scope grow with it, so they can be read from across the room
const zoom=()=>wall?Math.max(1.3,Math.min(2.6,R/330)):1, face2=(w,z)=>`${w} ${z}px "Mona Sans",Inter,system-ui,sans-serif`;
// the machine list stands in the corner under the headline. Each line wraps before it would reach the scope.
function seat(){
 const m=$('#machines'),l=[...m.children];m.style.top='';l.forEach(e=>e.style.maxWidth='');if(!corn)return;
 for(let i=0;i<3;i++){const top=2*R-m.offsetHeight;m.style.top=top+'px';l.forEach(e=>{const y=Math.max(0,top+e.offsetTop-R-6);e.style.maxWidth=Math.max(84,Math.floor(cx-Math.sqrt(Math.max(0,R*R-y*y))-10))+'px'})}
 m.style.top=2*R-m.offsetHeight+'px';
}
function layout(){
 const st=$('#stage'),wide=innerWidth>1120;W=$('#radar').clientWidth;st.classList.remove('corner');
 const fit=innerHeight-$('header').offsetHeight-$('#key').offsetHeight-44;
 R=Math.min(W/2-3,wide?Math.max(240,fit/2):W>=620?Math.max(300,(innerHeight-170)/2):400);
 // on a wide screen the words stand beside the scope, unless it would be clearly bigger with them above and below it
 const beside=Math.min(R,W/2-99),under=Math.max(240,Math.min(R,(fit-$('.head').offsetHeight-14)/2)),corner=wide&&beside>=under-8;corn=corner;st.classList.toggle('corner',corner);if(wide)R=corner?beside:under;
 cx=wall&&corner?Math.min(W-R-40,W*.62):W/2;
 const room=y=>corner?Math.floor(cx-Math.sqrt(R*R-(R-y)*(R-y))-10)+'px':'';$('.head').style.width=room(wall?R*.38:66);$('#sub').style.maxWidth=wall?'':room(136);
 H=Math.round(2*R+18);cy=R+4;seat();
 const d=Math.min(2,devicePixelRatio||1);for(const c of [cv,base]){c.width=W*d;c.height=H*d}cv.style.height=H+'px';
 base.style.height=H+'px';beam.style.cssText=`left:${cx-R}px;top:${cy-R}px;width:${2*R}px;height:${2*R}px`;
 const g=base.getContext('2d'),Z=zoom();g.setTransform(d,0,0,d,0,0);cx2.setTransform(d,0,0,d,0,0);
 // each zone is a step lighter than the one around it, and falls away toward its outer line, so the scope looks like it goes down to the center
 [[1,'#0b0f13','#11171c'],[ZONE[1][1],'#10161c','#172028'],[ZONE[2][1],'#161e26','#202b35']].forEach(([r,far,near],i)=>{const q=(ZONE[i+1]?.[1]||CORE)*R,c=g.createRadialGradient(cx,cy,q,cx,cy,r*R);c.addColorStop(0,far);c.addColorStop(1,near);g.fillStyle=c;g.beginPath();g.arc(cx,cy,r*R,0,TAU);g.fill()});
 g.lineWidth=1;for(let i=0;i<12;i++){const a=i*TAU/12;g.strokeStyle=i%3?'#ffffff09':'#ffffff12';g.beginPath();g.moveTo(cx+Math.cos(a)*R*CORE,cy+Math.sin(a)*R*CORE);g.lineTo(cx+Math.cos(a)*R,cy+Math.sin(a)*R);g.stroke()}
 g.strokeStyle='#46535f';[ZONE[1][1],ZONE[2][1]].forEach(r=>{g.beginPath();g.arc(cx,cy,r*R,0,TAU);g.stroke()});
 g.strokeStyle='#5d6b79';g.beginPath();g.arc(cx,cy,R-.5,0,TAU);g.stroke();
 for(let i=0;i<120;i++){const a=i*TAU/120,m=i%10===0,k=R-(m?10:5)*Z;g.strokeStyle=m?'#a2aebc':'#4d5965';g.beginPath();g.moveTo(cx+Math.cos(a)*k,cy+Math.sin(a)*k);g.lineTo(cx+Math.cos(a)*(R-1),cy+Math.sin(a)*(R-1));g.stroke()}
 g.font=face2(500,(R<220?12.5:14)*Z);g.textAlign='center';g.textBaseline='middle';
 pills=['Building','Waiting','Checks'].map((s,i)=>{const y=cy+ZONE[i][1]*R-(i?0:1),w=g.measureText(s).width+18*Z,h=(R<220?17:21)*Z;g.fillStyle='#090b0e';g.beginPath();g.roundRect(cx-w/2,y-h/2,w,h,h/2);g.fill();g.strokeStyle='#46535f';g.stroke();g.fillStyle='#c3cad3';g.fillText(s,cx,y+.5);return [cx-w/2,y-h/2,cx+w/2,y+h/2]});walls=null;
 crew(true);for(const k in pl){const o=pl[k];o.tx=o.lw=o.spot=undefined;if(!o.gone&&o.th!==null){if(o.wait!==0)o.r=goal(o);arc(o)}}sig='';
}
// how big a plane can be, so the fullest zone still has room
function fit(n,jump){
 const top=R<220?.85:R<300?1.05:R<400?1.2:Math.min(2.6,Math.max(1.25,R/(wall?300:370))),z=Math.min(top,...n.map((c,i)=>c?Math.sqrt(Math.PI*(ZONE[i][1]**2-ZONE[i][0]**2)*R*R*.56/c)/36:9));
 if(jump||z<aim||z>aim*1.12||z===top)aim=Math.max(.35,z);
}
const pad=()=>(11*aim+4)/R, inn=g=>ZONE[g][0]+pad()+(g===2?5/R:0), out=g=>ZONE[g][1]-pad()-(g?0:9/R), pace=g=>TAU/TURN[g], keep=(g,r)=>Math.max(inn(g),Math.min(out(g),r));
function depth(o){
 const f=o.f,s=phase(f),a=begun(f),k=f.due?((s[1]==='hold'?s[0]:t)-a)/(f.due-a):1;o.in=Math.max(o.in||0,Math.min(1,k));return out(o.g)+(inn(o.g)-out(o.g))*o.in;
}
// with no ETA a plane keeps to the middle of its zone, or to one of a few lanes when the zone is too full for one circle
const lanes=[0,0,0], goal=o=>keep(o.g,(o.f.first?depth(o):inn(o.g)+((o.lane||0)+.5)/(lanes[o.g]||1)*(out(o.g)-inn(o.g)))+(o.dr||0)/R);
// planes in a zone turn together. Two that get close ease apart, and the rest slowly even out.
function spread(dt,now){
 const D=33*aim;for(let g=0;g<3;g++){const A=[];for(const k in pl){const o=pl[k];if(!o.gone&&!o.out&&o.g===g&&o.wait!==0&&o.th!==null){o.v=o.u=0;A.push(o)}}
  const n=A.length;for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){const p=A[i],q=A[j],y=(p.r-q.r)*R;if(Math.abs(y)>=D)continue;const m=(p.r+q.r)/2*R;let x=wrap(p.off-q.off)*m;if(Math.abs(x)>=D)continue;const d=Math.hypot(x,y);if(d>=D)continue;if(Math.abs(x)<1)x=p.f.id<q.f.id?1:-1;
    const k=(D-d)/2;p.v+=Math.sign(x)*k;q.v-=Math.sign(x)*k;const e=y/Math.max(d,1)*k*.6;p.u+=e;q.u-=e}
  if(n>1){A.sort((a,b)=>a.off-b.off);A.forEach((o,i)=>{const a=A[(i+n-1)%n].off-(i?0:TAU),b=A[(i+1)%n].off+(i===n-1?TAU:0);o.v+=((a+b)/2-o.off)*o.r*R*(now?.1:.25*dt)})}
  const w=dt*flow*pace(g);for(const o of A){const m=o.v/(o.r*R);o.off=wrap(o.off+(now?m*.5:Math.max(-.7*w,Math.min(4*w,m*Math.min(1,dt*3)))));o.dr=((o.dr||0)+(now?o.u*.5:o.u*Math.min(1,dt*3)))*(now?.97:1-Math.min(1,dt*.6));if(now)o.r=goal(o)}}
}
const ringOf=s=>s[1]==='air'||s[1]==='around'||s[1]==='sched'?0:s[1]==='line'||s[1]==='hold'?1:2;
const lit=f=>sel.k==='home'||sel.k==='fuel'||sel.k==='new'||(sel.k==='flight'&&sel.id===f.id)||(sel.k==='project'&&sel.id===f.p)||(sel.k==='clash'&&(group(sel.id)?.up.includes(f.id)??true));
function button(f){
 const b=document.createElement('button');b.type='button';b.className='pl';b.dataset.f=f.id;b.innerHTML='<span class="tag"></span>';
 b.onfocus=()=>{if(b.matches(':focus-visible')){hover=f.id;tags()}};b.onblur=()=>{if(hover===f.id){hover=null;tags()}};layer.append(b);return b;
}
// a trail for a plane that was already flying before we looked
const arc=o=>{o.h=[];for(let q=20;q>=0;q--){const z=o.th-q*4*size/(o.r*R);o.h.push([cx+Math.cos(z)*o.r*R,cy+Math.sin(z)*o.r*R])}};
// who is on the scope, and in which zone
function crew(jump){
 const ord=Object.keys(P),nu=new Set();
 for(const k in pl)if(!by[k])pl[k].out=1;else pl[k].f=by[k];
 F.forEach(f=>{const s=phase(f),o=pl[f.id],on=s&&s[1]!=='stop'&&(s[1]!=='land'||(!calm.matches&&(t-s[0]<2||(o&&!o.out&&!jump))));
  if(!on||(s[1]==='land'&&calm.matches)){if(o)o.out=1;return}
  if(!jump&&o&&o.out&&s[1]==='land')return;
  const g=ringOf(s);if(!o||o.gone){const n=pl[f.id]={f,b:o?o.b:button(f),th:null,r:s[1]==='air'&&t-s[0]<4&&!jump&&!calm.matches?1.05:null,g,a:0,h:[],off:0,dr:0,wait:null};n.b.style.display='';nu.add(n)}
  else{o.out=0;o.f=f;if(o.g!==g){o.g=g;if(o.th!==null)o.off=wrap(o.th-rot[g])}}
  const n=pl[f.id];if(s[1]==='land'){if(jump||n.wait===null){n.wait=-1;n.fall=0}}else{n.wait=null;n.fall=0}});
 // planes that land together come down one at a time
 const q=Object.values(pl).filter(o=>o.wait===-1&&!o.out).sort((a,b)=>phase(a.f)[0]-phase(b.f)[0]),queue=Math.max(0,...Object.values(pl).map(o=>o.wait>0?o.wait:0));q.forEach((o,i)=>o.wait=.15+queue+i*.45);
 const here=[0,1,2].map(g=>Object.values(pl).filter(o=>!o.out&&!o.gone&&o.g===g&&(o.wait===null||o.wait>0)));
 fit(here.map(a=>a.length),jump);if(jump||calm.matches)size=aim;
 here.forEach((all,g)=>{const n=Math.max(1,Math.ceil(all.length*36*aim/(TAU*(inn(g)+out(g))/2*R)));
  if(n!==lanes[g]){lanes[g]=n;[...all].sort((a,b)=>(a.off+TAU)%TAU-(b.off+TAU)%TAU).forEach((o,i)=>o.lane=i%n)}else all.filter(o=>nu.has(o)||o.lane===undefined||o.lg!==g).forEach(o=>{const c=Array(n).fill(0);all.forEach(x=>{if(x!==o&&x.lg===g)c[x.lane]++});o.lane=c.indexOf(Math.min(...c))});all.forEach(o=>o.lg=g);
  const set=o=>{if(o.r===null||jump&&o.r>1)o.r=goal(o);o.th=rot[g]+o.off;if(o.r<1)arc(o)};
  if(jump||calm.matches){all.sort((a,b)=>ord.indexOf(a.f.p)-ord.indexOf(b.f.p)).forEach((o,i)=>{o.off=wrap(i*TAU/all.length);o.lane=i%n;o.dr=0;o.th=0;o.r=goal(o)});return}
  all.filter(o=>nu.has(o)).forEach(o=>{const z=all.filter(x=>x.th!==null).map(x=>(x.off+TAU)%TAU).sort((x,y)=>x-y);let best=-1,at=0;z.forEach((x,i)=>{const nx=i+1<z.length?z[i+1]:z[0]+TAU;if(nx-x>best){best=nx-x;at=(x+nx)/2}});o.off=wrap(at);set(o);if(o.r>1)lights.push({k:0,th:o.th,c:P[o.f.p].c})})});
 if(jump||calm.matches){for(let i=0;i<160;i++)spread(1,true);here.forEach((all,g)=>all.forEach(o=>{o.th=rot[g]+o.off;arc(o)}))}
}
function tags(){
 for(const k in pl){const o=pl[k],f=o.f,s=phase(f);if(!s||o.gone)continue;const T=o.b.firstChild,G=groupOf(f.id);let cls='',x='';
  if(hover===k||(sel.k==='flight'&&sel.id===k)){cls='info';x=sign(f)+esc(f.n)+`<small>${plain(arrival(f,s))}</small>`}
  else if(sel.k==='clash'&&G?.id===group(sel.id)?.id&&G){cls='care';x=sign(f)+esc(short(f.n,34))}else if(s[1]==='hold'){cls='you';x=sign(f)+'Needs you'}else if(late(f,s)){cls='care';x=sign(f)+'Late'}else if(s[3]){cls='care';x=sign(f)+esc(s[3])}else if(G&&G.up.length<5){cls='care';x=sign(f)+(G.up.length>1?'Same file':'Old version')}
  if(o.tx!==x||o.tc!==cls){o.tx=x;o.tc=cls;T.innerHTML=x;T.className='tag '+cls;o.tw=T.offsetWidth;o.ht=T.offsetHeight;o.spot=undefined}
  o.b.classList.toggle('top',!!x);o.b.style.opacity=lit(f)?1:.35;
  const say=`${f.cs}, ${f.n}, ${P[f.p].n}, ${SAY[s[1]]}, ${plain(arrival(f,s))}`;if(o.say!==say){o.say=say;o.b.setAttribute('aria-label',say)}}
}
const plain=h=>h.replace(/<[^>]*>/g,'');
function move(dt){
 const want=hover&&pl[hover]&&!pl[hover].gone?0:1;flow+=(want-flow)*Math.min(1,dt*5);size+=(aim-size)*Math.min(1,dt*2);beat++;
 if(!calm.matches){for(let g=0;g<3;g++)rot[g]=wrap(rot[g]+dt*flow*pace(g));spread(dt)}
 const g=cx2;g.clearRect(0,0,W,H);
 if(!calm.matches){sweep=wrap(sweep+dt*TAU/12);beam.firstChild.style.transform=`rotate(${(sweep+Math.PI/2).toFixed(4)}rad)`}
 for(let i=lights.length;i--;){const l=lights[i];l.k+=dt/1.8;if(l.k>=1||calm.matches){lights.splice(i,1);continue}const q=.05+.3*(1-(1-l.k)**3);g.globalAlpha=(1-l.k)**1.5;g.strokeStyle=l.c;g.lineWidth=3.5;g.beginPath();g.arc(cx,cy,R-1,l.th-q,l.th+q);g.stroke()}g.globalAlpha=1;
 let coming=0;const L=[];
 for(const k in pl){const o=pl[k];if(o.gone)continue;const f=o.f,s=phase(f);
  if(o.wait!==null&&!o.out){coming++;if(o.wait>0){o.wait-=dt;if(o.wait<=0)o.wait=0}}
  if(o.out||!s){o.a-=dt*(calm.matches?99:3.5);if(o.a<=0){o.gone=1;o.b.style.display='none';o.h.length=0;if(hover===k)hover=null;if(!by[k]){o.b.remove();delete pl[k]}continue}}else o.a=calm.matches?1:Math.min(1,o.a+dt*2.4);
  if(o.wait===0&&!o.out){ // final approach
   const sp=TAU/TURN[2]*Math.pow(SOLO[2]/Math.max(o.r,.13),1.4)*1.9;o.fall=(o.fall||0)+dt;o.th=o.th+dt*sp;o.r-=dt*Math.max(.05,o.r*.3)*Math.min(1,o.fall/.7);
   if(o.r<CORE*.92){o.out=1;o.a=0;pulse={k:0,c:P[f.p].c};down=f.cs;o.gone=1;o.b.style.display='none';o.h.length=0;coming--;if(hover===k)hover=null;continue}
  }else{const b=goal(o);o.th=rot[o.g]+o.off;o.r=calm.matches?b:o.r+(b-o.r)*Math.min(1,dt*1.5)}
  const x=cx+Math.cos(o.th)*o.r*R,y=cy+Math.sin(o.th)*o.r*R,l=o.h.at(-1);
  // it points along its circle, tilted by how fast it's moving in or out. That comes from its speed, not from the last step, which on a fast screen is too small to tell
  {const vr=dt>0&&o.pr!==undefined&&!calm.matches?(o.r-o.pr)*R/dt:0,vt=dt>0&&o.pt!==undefined?wrap(o.th-o.pt)*o.r*R/dt:0;o.ang=o.th+Math.PI/2-(Math.abs(vr*dt)<40?Math.atan2(vr,Math.max(vt,.5*pace(o.g)*o.r*R)):0);o.pr=o.r;o.pt=o.th}
  if(!l||Math.hypot(x-l[0],y-l[1])>3.2)o.h.push([x,y]);
  o.x=x;o.y=y;let d=0,i=o.h.length-1;const long=(o.wait===0?150:92)*size;for(;i>0;i--){d+=Math.hypot(o.h[i][0]-o.h[i-1][0],o.h[i][1]-o.h[i-1][1]);if(d>long)break}if(i>0)o.h.splice(0,i);
  if(calm.matches)arc(o);
  L.push(o)}
 // what's in whose way, drawn only when you ask: between the planes, or to the center for a change that already landed
 {const G=sel.k==='clash'?group(sel.id):sel.k==='flight'?groupOf(sel.id):groupOf(hover);if(G){const at=i=>{const o=pl[i];return o&&!o.gone&&!o.out?[o.x,o.y]:[cx,cy]};g.strokeStyle=COL.care;g.lineWidth=1.5;g.setLineDash([3,5]);for(const c of G.l){const a=at(c.a),b=at(c.b);g.beginPath();g.moveTo(...a);g.lineTo(...b);g.stroke()}g.setLineDash([])}}
 // center
 const n=F.filter(f=>(phase(f)||[])[1]==='land').length-coming;pulse.k+=dt;
 // coming down: runway lights chase around the center until it touches, then two rings go out and the center says who landed
 const Z=zoom(),still=calm.matches,due=L.find(o=>o.wait===0&&!o.out);if(due){const c=P[due.f.p].c;for(let i=0;i<36;i++){const a=i*TAU/36,q=still?.5:1-((sweep*4-a)%TAU+TAU)%TAU/TAU;g.globalAlpha=.18+.82*q*q*q;g.fillStyle=c;g.beginPath();g.arc(cx+Math.cos(a)*R*(CORE+.026),cy+Math.sin(a)*R*(CORE+.026),1.5*Math.max(1,R/400),0,TAU);g.fill()}g.globalAlpha=1}
 if(!still)for(const [from,wide] of [[0,.16],[.28,.1]]){const k=(pulse.k-from)/1.5;if(k<0||k>1)continue;g.globalAlpha=(1-k)**1.6;g.strokeStyle=pulse.c;g.lineWidth=3.5-2.5*k;g.beginPath();g.arc(cx,cy,R*(CORE+wide*(1-(1-k)**3)),0,TAU);g.stroke();g.globalAlpha=1}
 g.fillStyle='#090b0e';g.beginPath();g.arc(cx,cy,R*CORE,0,TAU);g.fill();if(pulse.k<2.6&&!still){g.globalAlpha=.3*(1-pulse.k/2.6);g.fillStyle=pulse.c;g.fill();g.globalAlpha=1}g.strokeStyle=pulse.k<2.6&&!still?pulse.c:'#8793a1';g.lineWidth=1.5;g.stroke();
 const who=down&&pulse.k<3.2,fs=(R<220?19:Math.min(40,R*.088))*(wall?Math.max(1,R/440):1),sm=(R<220?11:14)*Z;g.textAlign='center';g.textBaseline='middle';g.fillStyle='#f3f5f8';g.font=face2(600,fs);g.fillText(n,cx,cy-fs*.28);g.fillStyle=who?'#fff':'#a3adb9';g.font=face2(who?600:500,sm);if(who){const w=g.measureText(down).width;if(w>R*CORE*1.62)g.font=face2(600,sm*R*CORE*1.62/w)}g.fillText(who?down:'landed',cx,cy+fs*.58);
 g.lineCap='butt';
 for(const o of L){const f=o.f,s=phase(f)||[0,''],c=P[f.p].c,v=o.a*(lit(f)?1:.18)*(f.stale?.35:1),h=o.h,m=h.length;g.strokeStyle=c;
  if(s[1]!=='sched')for(let i=1;i<=m;i++){const q=i/m,e=i===m?[o.x,o.y]:h[i];g.globalAlpha=v*.7*Math.pow(q,1.7);g.lineWidth=(1+4.6*q)*size;g.beginPath();g.moveTo(h[i-1][0],h[i-1][1]);g.lineTo(e[0],e[1]);g.stroke()}}
 for(const o of L){const f=o.f,s=phase(f)||[0,''],c=P[f.p].c,v=o.a*(lit(f)?1:.18)*(f.stale?.35:1);
  o.gl=calm.matches?0:Math.max(0,1-wrap2(sweep-o.th)/TAU*3)**2;if(o.gl>.02){const w=30*size;g.globalAlpha=v*.5*o.gl;g.drawImage(halo(c),o.x-w,o.y-w,2*w,2*w)}
  g.globalAlpha=v;const cl=groupOf(f.id),me=(sel.k==='flight'&&sel.id===f.id)||hover===o.f.id,z=Math.max(.7,size);
  if(s[1]==='hold'){const q=calm.matches?.3:(performance.now()/1500)%1;g.strokeStyle=COL.you;g.lineWidth=2;g.beginPath();g.arc(o.x,o.y,17*z,0,TAU);g.stroke();g.globalAlpha=v*(1-q)*.8;g.beginPath();g.arc(o.x,o.y,(17+14*q)*z,0,TAU);g.stroke();g.globalAlpha=v}
  else if((s[3]||cl||late(f,s))&&s[1]!=='land'){g.strokeStyle=COL.care;g.lineWidth=1.7;g.beginPath();g.arc(o.x,o.y,17*size,0,TAU);g.stroke()}
  if(me){g.strokeStyle='#fff';g.lineWidth=1.8;g.beginPath();g.arc(o.x,o.y,20.5*z,0,TAU);g.stroke()}
  plane(g,o.x,o.y,o.ang,size*(o.wait===0?Math.max(.45,Math.min(1,o.r/SOLO[2])):1),c,s[1]==='sched');g.globalAlpha=1;
  if(o.tx||(beat+m0(o))%8===0){o.b.style.transform=`translate(${o.x}px,${o.y}px)`;if(o.tx)settleTag(o,L)}
 }
 names(g,L,dt);
}
// where a plane's tag goes: beside it, or above or below when that would cover another plane. It stays put until its place goes bad
const SPOTS=[[1,0],[-1,0],[0,-1],[0,1],[1,-1],[-1,-1],[1,1],[-1,1]];
function settleTag(o,L){
 const w=o.tw||0,h=o.ht||28,k=Math.max(20,18*size+4),rect=([x,y])=>{const X=x>0?o.x+(y?k*.6:k):x<0?o.x-(y?k*.6:k)-w:o.x-w/2,Y=y>0?o.y+(x?k*.6:k):y<0?o.y-(x?k*.6:k)-h:o.y-h/2;return [X,Y,X+w,Y+h]};
 const cost=(d,i)=>{const b=rect(d);let c=i*.1;if(b[0]<0||b[2]>W||b[1]<0||b[3]>H)c+=50;for(const a of walls||[])if(b[0]<a[2]&&a[0]<b[2]&&b[1]<a[3]&&a[1]<b[3])c+=20;const m=11*size;for(const q of L)if(q!==o&&!q.out&&q.x>b[0]-m&&q.x<b[2]+m&&q.y>b[1]-m&&q.y<b[3]+m)c+=5;for(const q of L)if(q!==o&&q.tx&&q.box&&b[0]<q.box[2]&&q.box[0]<b[2]&&b[1]<q.box[3]&&q.box[1]<b[3])c+=8;if(Math.hypot(Math.max(b[0]-cx,cx-b[2],0),Math.max(b[1]-cy,cy-b[3],0))<R*CORE)c+=3;return c};
 if(o.spot===undefined||beat%12===0&&cost(SPOTS[o.spot],0)>=3){const out=o.x>cx?[0,1]:[1,0];let best=1e9,at=0;SPOTS.forEach((d,i)=>{const c=cost(d,i<2?out[i]:i);if(c<best-.01){best=c;at=i}});if(o.spot===undefined||best+2<cost(SPOTS[o.spot],0))o.spot=at}
 const b=o.box=rect(SPOTS[o.spot]),T=o.b.firstChild,x=`translate(${(b[0]-o.x+22).toFixed(1)}px,${(b[1]-o.y+22).toFixed(1)}px)`;if(o.at!==x)T.style.transform=o.at=x}
// each plane's label, like on a real radar: its callsign, the time it has left, and a thin line to the plane. They show while there's room for them all.
// One that would cover another plane, a label or the words around the scope tries its other corners, then waits until one is clear.
const leftOf=(f,s)=>f.stale?'Quiet':s[1]==='air'&&t-begun(f)<1?'Took off':!f.due?'':t>f.due-1?'Due now':span(f.due-t);
function names(g,L,dt){
 const Z=zoom(),small=R<220,few=L.length<=(small?7:R<420?16:24),fs=(small?11.5:13)*Z,lh=fs*1.24,box=[...pills],hit=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
 if(!walls||beat%40===0){const c=cv.getBoundingClientRect();walls=corn?[...document.querySelectorAll('#say span,#sub,#machines li')].map(e=>e.getBoundingClientRect()).filter(b=>b.width).map(b=>[b.left-c.left-4,b.top-c.top-2,b.right-c.left+8,b.bottom-c.top+2]):[]}box.push(...walls);
 for(const o of L){const z=(o.tx?18:10)*size+3;box.push([o.x-z,o.y-z,o.x+z,o.y+z,o]);if(o.tx&&o.box)box.push([...o.box,o])}
 g.textBaseline='middle';g.lineJoin='round';
 for(const o of L){const f=o.f,s=phase(f)||[0,''],sub=leftOf(f,s),k=f.cs+sub+fs;let to=0;
  if(o.lw?.[0]!==k){g.font=face2(600,fs);const a=g.measureText(f.cs).width;g.font=face2(500,fs*.94);o.lw=[k,Math.max(a,sub?g.measureText(sub).width:0)]}
  const w=o.lw[1],h=(sub?2:1)*lh;
  if(few&&!o.tx&&o.wait!==0&&!o.out&&!(sel.k==='flight'&&sel.id===f.id)){
   const X=o.x>=cx?1:-1,Y=o.y>=cy?1:-1,far=11*size+(small?5:10)*Z,at=d=>{const x=o.x+d[0]*far,y=o.y+d[1]*(far*.72+h/2);return [d[0]>0?x:x-w-7,y-h/2,d[0]>0?x+w+7:x,y+h/2,x,y,d]};
   const free=b=>b[0]>1&&b[2]<W-1&&b[1]>1&&b[3]<H&&!(Math.hypot(Math.max(b[0]-cx,cx-b[2],0),Math.max(b[1]-cy,cy-b[3],0))<R*CORE+3)&&!box.some(q=>q[4]!==o&&hit(b,q))&&!o.h.some((p,i)=>i%3===0&&p[0]>b[0]&&p[0]<b[2]&&p[1]>b[1]&&p[1]<b[3]);
   const side=(o.sd?[o.sd]:[]).concat([[X,Y],[X,-Y],[-X,Y],[-X,-Y]]).find(d=>free(at(d))),was=o.sd&&side&&side[0]===o.sd[0]&&side[1]===o.sd[1];
   if(side&&(was||!(o.la>.05)))o.sd=side,to=1;
   if(o.sd){const b=at(o.sd);o.lb=b;if(to)box.push([b[0]-2,b[1]-1,b[2]+2,b[3]+1,f])}}
  o.la=calm.matches?to:Math.max(0,Math.min(1,(o.la||0)+(to?dt*4:-dt*6)));
  if(o.la>0&&o.lb&&!o.tx){const b=o.lb,[dx,dy]=b[6],x=b[4]+dx*7,top=b[1]+lh/2+.5,a=o.la*o.a*(lit(f)?1:.25)*(f.stale?.5:1),e=Math.hypot(b[4]-o.x,b[5]-o.y)||1,n=12*size;
   g.globalAlpha=a*(.5+.5*(o.gl||0));g.strokeStyle='#7f8b99';g.lineWidth=Z;g.beginPath();if(e>n){g.moveTo(o.x+(b[4]-o.x)/e*n,o.y+(b[5]-o.y)/e*n);g.lineTo(b[4],b[5])}g.moveTo(b[4],b[1]+2);g.lineTo(b[4],b[3]-2);g.stroke();
   g.textAlign=dx>0?'left':'right';g.globalAlpha=a;g.strokeStyle='#0c1014';g.lineWidth=3.5;g.font=face2(600,fs);g.strokeText(f.cs,x,top);g.fillStyle='#e6eaf0';g.fillText(f.cs,x,top);
   if(sub){g.font=face2(500,fs*.94);g.strokeText(sub,x,top+lh);g.fillStyle='#a9b3bf';g.fillText(sub,x,top+lh)}g.globalAlpha=1}}
}
const m0=o=>o.n??(o.n=Math.random()*8|0);
// the nearest plane to a point, so small planes are still easy to hit
const near=(e,far)=>{const b=cv.getBoundingClientRect(),x=e.clientX-b.left,y=e.clientY-b.top;let best=null,d=far;for(const k in pl){const o=pl[k];if(o.gone||o.out)continue;const q=Math.hypot(o.x-x,o.y-y);if(q<d){d=q;best=k}}return best};
cv.addEventListener('pointermove',e=>{if(e.pointerType!=='mouse')return;const k=near(e,hover?30:24);if(k!==hover){hover=k;cv.style.cursor=k?'pointer':'';tags()}});
cv.addEventListener('pointerleave',()=>{if(hover){hover=null;tags()}});cv.addEventListener('click',e=>{const k=near(e,e.pointerType==='touch'?34:30);if(k)choose({k:'flight',id:k});else if(sel.k!=='home')choose({k:'home'})});
function key(){
 const n={};F.forEach(f=>{if(up(phase(f)))n[f.p]=(n[f.p]||0)+1});const l=Object.keys(P).filter(k=>n[k]||sel.k==='project'&&sel.id===k).sort((a,b)=>(n[b]||0)-(n[a]||0)||(P[a].n<P[b].n?-1:1));
 const h=l.map(k=>`<button type="button" data-p="${esc(k)}" class="${n[k]?'':'none'}" aria-pressed="${sel.k==='project'&&sel.id===k}"><svg width="19" height="18" viewBox="-14 -13 28 26" aria-hidden="true"><path d="${STUB}" fill="${P[k].c}"/></svg>${esc(P[k].n)}<span>${n[k]||''}</span></button>`).join('');
 const el=$('#key'),was=el.offsetHeight;if(el.h!==h)el.innerHTML=el.h=h;return el.offsetHeight!==was;
}

// ---- words
const nm=k=>k?k.split('/').pop():'No repo', helpers=n=>n+(n>1?'\u00a0helpers':'\u00a0helper'), list=a=>a.length<2?a.join(''):a.slice(0,-1).join(', ')+' and '+a.at(-1);
function head(){
 const a=F.filter(f=>up(phase(f))).length,h=holding(),M=side.machines,out=M.filter(m=>!m.heard),quiet=M.filter(m=>m.heard&&(m.quiet||!m.ok));
 $('#say').innerHTML=!ready?'<span>Reaching the tower.</span>':`<span>${a?a+' in the air.':'The sky is clear.'}</span> <span${h.length?' class="yo"':''}>${h.length?(h.length>1?h.length+' need you.':(h[0].p?esc(nm(h[0].p)):'1')+' needs you.'):'Nothing needs you.'}</span>`;
 const fresh=a?null:ended('land')[0],fly=F.filter(f=>up(phase(f))),lt=fly.filter(f=>late(f)).length,due=Math.max(...fly.map(f=>f.due||1e9)),tail=lt?` ${lt} running late.`:a&&due<1e9?due<=t?' The last one is due any minute.':` The last ETA is ${when(due).replace(' ','\u00a0')}.`:'';
 $('#sub').textContent=!ready?'':!linked?'The tower stopped answering. Trying again.':(quiet.length?list(quiet.map(m=>m.name))+(quiet.length>1?' have':' has')+' gone quiet.':out.length?`Watching ${M.length-out.length} of ${M.length} machines.`:!side.github.ok?'GitHub isn’t answering.':M.length===1?`Watching ${M[0].name}.`:`Watching all ${M.length}\u00a0machines.`)+(wall&&h.length?` ${h[0].cs} asks: “${short(phase(h[0])[2],140)}”`:tail||(!a&&fresh?` ${fresh.cs.replace(' ','\u00a0')} landed last, at ${when(phase(fresh)[0]).replace(' ','\u00a0')}.`:''));
 $('#stage').classList.toggle('lost',ready&&!linked);const nu=$('#n-up');nu.hidden=!a;nu.innerHTML=a+'<span class="vh"> in the air</span>';
 const lone=fly.filter(f=>!f.on).length; // its agent runs on a computer that isn't connected
 const el=$('#machines'),html=M.map(m=>{const n=F.filter(f=>f.on===m.name&&up(phase(f))).length;return `<li class="${m.heard&&!m.quiet&&m.ok&&!m.cant?.length?'on':m.heard?'bad':''}"><b>${esc(m.name)} <i>${esc(m.code||'')}</i></b><span>${!m.heard?'Not connected yet':!m.ok?'Can’t read T3 Code':m.quiet?'Last heard '+when((m.heard-day0)/6e4):m.cant?.length?'Can’t read '+m.cant.join(' or '):[n&&n+'\u00a0in\u00a0the\u00a0air',m.help&&helpers(m.help)+(n?'':' working')].filter(Boolean).join(', ')||'Nothing running'}</span></li>`}).join('')+(lone?`<li><b>Elsewhere</b><span>${lone}, seen on GitHub</span></li>`:'')+(side.github.ok?'':'<li class="bad"><b>GitHub</b><span>Not answering</span></li>');
 if(el.h!==html){el.innerHTML=el.h=html;seat()}
}
const prs=f=>(f.links||[]).map(l=>'PR '+l[0]).filter(x=>x!==f.cs), sign=f=>`<b class="cs">${esc(f.cs)}</b>`, also=f=>prs(f).length?`<span class="pr">${prs(f).length>2?prs(f).length+' pull requests':esc(prs(f).join(', '))}</span>`:'';
const back='<button type="button" class="txt" data-go="home">Back to the tower</button>', link=(u,s)=>`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(s)}</a>`;
// a Codex link only opens where the Codex app is, so it's left out on a phone
const VIA={t3:'T3 Code',claude:'Claude Code',codex:'Codex'}, opens=f=>f.u&&(!f.u.startsWith('codex:')||matchMedia('(pointer:fine)').matches);

// ---- questions. A card is made once and kept, so what you've picked or typed stays when the rest of the page changes.
let may=false,seen;const cards=new Map(), WHY={many:'It asked several things at once, so answer them there.',permission:'Permission prompts are only answered in the app itself.',claude:'Claude Code doesn’t take answers from outside.',codex:'This session doesn’t take answers from outside.',t3:'T3 Code’s command isn’t on that machine.'};
const short=(s,n=26)=>s.length>n?s.slice(0,n-1).trimEnd()+'…':s;
function card(f){
 const s=phase(f),k=f.ask||{},id=k.id||f.id;let c=cards.get(id);
 if(!c){
  c=document.createElement('div');c.className='ask';c.at=s[0];c.can=k.can&&may;const qs=c.can?k.qs:[{text:s[2]}];cards.set(id,c);
  c.innerHTML=`<div class="top"><p class="from">${esc(f.cs)}, ${esc(nm(f.p))}, waiting since ${when(s[0])}</p><h3>${esc(f.n)}</h3></div>${qs.map((x,i)=>c.can?`<fieldset data-i="${i}"><legend>${esc(x.text)}</legend>${x.options.map((o,j)=>`<label class="pickone"><input type="${x.multi?'checkbox':'radio'}" name="${esc(id)}-${i}" value="${j}"><span><b>${esc(o.label)}</b>${o.about?`<small>${esc(o.about)}</small>`:''}</span></label>`).join('')}${x.free?`<textarea rows="${x.options.length?1:3}" maxlength="4000" aria-label="Your own answer" placeholder="${x.options.length?'Or say it your way':'Your answer'}"></textarea>`:''}</fieldset>`:`<p class="q">${esc(x.text)}</p>`).join('')}<p class="note" role="status"></p><div class="acts"></div>`;
  const read=()=>[...c.querySelectorAll('fieldset')].map((b,i)=>{const pick=[...b.querySelectorAll('input:checked')].map(x=>+x.value),say=b.querySelector('textarea')?.value.trim()||'';return pick.length?{pick,as:pick.map(j=>qs[i].options[j].label).join(', ')}:say?{say,as:say}:null});
  // choosing one of its answers and writing your own are either-or
  c.oninput=e=>{const b=e.target.closest('fieldset');if(e.target.matches('textarea')){e.target.style.height='auto';e.target.style.height=e.target.scrollHeight+2+'px';if(e.target.value.trim())b.querySelectorAll('input:checked').forEach(x=>{x.checked=false})}else{const w=b.querySelector('textarea');if(w)w.value=''}c.error='';paint(c)};
  c.read=read;c.send=async()=>{const a=read();if(c.busy||a.some(x=>!x))return;c.busy=true;c.error='';c.said=a.map(x=>x.as).join('. ');paint(c);
   try{const r=await fetch('answer',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({flight:c.f.id,ask:id,answers:a.map(({pick,say})=>pick?{pick}:{say})})}),j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'The tower didn’t take it. Try again.');c.out=true}
   catch(e){c.busy=false;c.error=e instanceof TypeError?'The tower didn’t answer. Try again.':e.message}paint(c)};
 }
 c.f=f;paint(c);return c;
}
function paint(c){
 const f=c.f,k=f.ask||{},s=k.sent,app=VIA[f.via];
 if(s?.state==='failed'&&c.last!=='failed'){c.busy=c.out=false;c.error=(s.error||'It didn’t get through.').replace(/([^.!?…])$/,'$1.')}c.last=s?.state;
 const going=c.busy||c.out||s&&s.state!=='failed',done=s?.state==='done'||c.gone,said=short(s?.said||c.said||'',60),a=c.can?c.read():[],one=a.length===1&&a[0]?.pick;
 const note=done?`Answered “${said}”. It’s back to work.`:going?`Sending “${said}” to ${f.on}.`:c.error||(c.can?'':may?WHY[k.why]||'':'');
 const sig=JSON.stringify([note,going,done,a.map(x=>x?.as),opens(f),c.error]);if(c.sig===sig)return;c.sig=sig;
 c.classList.toggle('done',!!done);c.classList.toggle('bad',!!c.error&&!going);c.querySelectorAll('fieldset').forEach(b=>{b.disabled=!!going});c.querySelector('.note').textContent=note;
 const ready=a.length&&a.every(Boolean),h=(c.can&&!going?`<button type="button" class="pri" data-send${ready?'':' disabled'}>${!ready?(a.length>1?'Answer each one':k.qs[0].options.length?'Choose an answer':'Write an answer'):one?`Send “${esc(short(a[0].as))}”`:'Send answer'+(a.length>1?'s':'')}</button>`:'')+(going?'':opens(f)?`<a class="${c.can?'sec':'pri'}" href="${esc(f.u)}" target="_blank" rel="noopener">${c.can?'Open':'Answer'} in ${app}</a>`:c.can?'':`<span class="pri plainly">Answer it in ${app}</span>`)+(done?'':`<button type="button" class="sec more" data-f="${esc(f.id)}">Details</button>`),el=c.querySelector('.acts'),had=el.contains(document.activeElement);
 el.innerHTML=h;if(had)(el.querySelector('[data-send]:not(:disabled)')||el.querySelector('a,button'))?.focus({preventScroll:true});
}
// the cards to show: open questions, and for a few seconds the ones just answered
function asked(only){
 const h=holding(),open=new Set(h.map(f=>f.ask?.id||f.id));
 for(const [id,c] of cards)if(!open.has(id)){if((c.out||c.last==='done')&&!c.gone){c.gone=t;c.f={...c.f,...by[c.f.id]};paint(c);setTimeout(()=>tick(0,true),6200)}if(!c.gone||t-c.gone>.1)cards.delete(id)}
 return [...h.filter(f=>!only||f.id===only).slice(0,3).map(card),...[...cards.values()].filter(c=>c.gone&&(!only||c.f.id===only))];
}
function place(el,l){for(const c of [...el.children])if(!l.includes(c))c.remove();l.forEach((c,i)=>{if(el.children[i]!==c)el.insertBefore(c,el.children[i]||null)})}

// ---- collisions. Warnings that share a plane belong together, so nine agents on one file make one warning, not thirty-six.
let groups=[];const NUM=['No','One','Two','Three','Four','Five','Six','Seven','Eight','Nine'];
function regroup(){
 const l=[];for(const c of CLASH){const mine=l.filter(g=>g.p===c.p&&g.l.some(x=>[c.a,c.b].some(i=>i&&(i===x.a||i===x.b)))),g={p:c.p,l:[c]};for(const m of mine){g.l.push(...m.l);l.splice(l.indexOf(m),1)}l.push(g)}
 groups=l.map(g=>{const ids=[...new Set(g.l.flatMap(c=>[c.a,c.b]))].filter(i=>i&&by[i]&&up(phase(by[i]))),n=Math.max(...g.l.map(c=>c.n)),files=[...new Set(g.l.flatMap(c=>c.files))];
  return {...g,l:g.l.sort((a,b)=>a.began-b.began||(a.id<b.id?-1:1)),up:ids,both:g.l.some(c=>c.kind==='both'),files,n:Math.max(n,files.length),part:files.length>n}}).filter(g=>g.up.length).map(g=>({...g,id:g.l[0].id})).sort((a,b)=>b.both-a.both||b.up.length-a.up.length||a.l[0].began-b.l[0].began);
}
const groupOf=i=>i?groups.find(g=>g.up.includes(i)):null, group=id=>groups.find(g=>g.l.some(c=>c.id===id));
// the last part of a path, with its folder when the name alone says little
const file=p=>{const a=p.split('/');return a.slice(/^(page|index|route|layout|main|mod|lib|README|types?|styles?|utils?|config|__init__)\b/i.test(a.at(-1))?-2:-1).join('/')};
const topic=g=>g.up.length>1?`${NUM[g.up.length]||g.up.length} agents are changing ${g.part?'some of the same files':g.n>1?`the same ${g.n} files`:file(g.files[0])}`:`Working from an old version of ${g.n>1?g.n+' files':file(g.files[0])}`;
const caution=g=>`<button type="button" class="it c" data-c="${esc(g.id)}"><b>${esc(topic(g))}</b><span>${esc(nm(g.p))}. ${esc(list([...g.up.slice(0,2).map(i=>'“'+short(by[i].n,40)+'”'),...(g.up.length>2?[g.up.length-2+' more']:[])]))}</span></button>`;
const dot=p=>`<i class="dot" style="background:${P[p].c}"></i>`, item=(f,s,c)=>`<button type="button" class="it${c?' late':''}" data-f="${esc(f.id)}"><b>${esc(f.n)}</b><span><em>${esc(f.cs)}</em> ${s}</span></button>`;
const ended=k=>F.filter(f=>phase(f)[1]===k&&phase(f)[0]>=0).sort((a,b)=>phase(b)[0]-phase(a)[0]);
const gone=f=>`<div>${back}<h2 class="big" tabindex="-1">${esc(f)}</h2><p class="why">It’s no longer on the board.</p></div>`;
// ---- the terminal: a gate for each of GitHub's runners, the jobs waiting for one, and the last 24 hours
let CREW=null;const at=x=>(x-day0)/6e4, brief=ms=>ms===null?'':ms<1000?'none':ms<6e4?Math.round(ms/1000)+' s':span(ms/6e4), about=ms=>brief(ms<6e4?ms:Math.round(ms/6e4)*6e4), many=(n,s)=>n+' '+s+(n===1?'':'s');
const gdot=j=>`<i class="dot" style="background:${j.c||'#6d7784'}"></i>`, away=()=>CREW?.away||[], held=()=>CREW?[...CREW.crews.flatMap(g=>g.stands).filter(s=>s.state==='work'),...away()]:[];
const expiring=()=>CREW?.key==='ok'&&CREW.ends&&CREW.ends-Date.now()<14*864e5, worries=()=>CREW?CREW.care.length+(CREW.key==='bad')+(expiring()?1:0):0;
// a gate works a flight while it's still in the air: its jobs at gates, and its jobs waiting for one
const serving=id=>[...held().filter(s=>s.job?.f===id).map(s=>[s.job,'at '+(s.gate?'gate '+s.gate:s.id.startsWith('job-')?'a remote gate':s.id)]),...(CREW?.line||[]).filter(j=>j.f===id).map(j=>[j,'waiting for a gate'])];
const HOSTED='github actions', hall=g=>g.letter?'Concourse '+g.letter:g.id===HOSTED?'Remote gates':'Gates', hallName=g=>g.id===HOSTED?'GitHub’s machines':g.id?g.name:'', gateOf=s=>s.gate?'gate '+s.gate:s.id;
const titled=g=>`${esc(hall(g))}${hallName(g)?`<em>${esc(hallName(g))}</em>`:''}`, ENDS={ok:['CLEARED','cleared','ok'],bad:['FAILED','failed','bad'],stop:['STOPPED','stopped','dim']}, flightOf=j=>j.cs||(j.pr?'PR '+j.pr:'');
// what the sign says, and its color. It only ever holds a flight or how the gate is, because longer words are hard to read on tiles
const posted=s=>s.job?[flightOf(s.job)||'WORKING','']:s.last?[ENDS[s.last.how][0],ENDS[s.last.how][2]]:s.state==='work'?['WORKING','dim']:s.state==='gone'?['MISSING','care']:s.state==='ready'?['TURNING','dim']:s.state==='idle'?['UNKNOWN','dim']:['OPEN','dim'];
function gate(s){
 const j=s.job||s.last,run=s.job,go=run&&run.started?Math.max(0,t-at(run.started)):0,use=run?.usual/6e4,word=posted(s)[0],slot='<span class="post"></span>',say=word[0]+word.slice(1).toLowerCase(),cls=run?'work':s.last?'work '+s.last.how:s.state;
 const sign=run?.cs?`<button type="button" class="cs" data-f="${esc(run.f)}" aria-label="${esc(run.cs)}, ${esc(run.t)}">${slot}</button>`:`<span class="vh">${esc(run&&flightOf(run)||say)}</span>${slot}`;
 const what=j?`<p class="jb">${j.u?link(j.u,j.n):esc(j.n)}</p><p class="calm">${gdot(j)}${esc(nm(j.repo))}${flightOf(j)?run?'':', '+esc(flightOf(j)):j.branch?', '+esc(j.branch):''}</p>`:`<p class="jb">${s.state==='work'?'Finding out on what.':s.state==='gone'?`Last seen ${on(at(s.since))}`:s.state==='idle'?`Not on a job. Last seen ${on(at(s.since))}`:s.state==='ready'?'Getting ready for its next job.':'Ready for a job.'}</p>`;
 return `<li class="st ${cls}" data-stand="${esc(s.id)}"><p class="no">${s.gate?`<b class="gt"><span class="vh">Gate </span>${esc(s.gate)}</b>`:''}${run?`<span class="so${run.long?' lt':''}">${go<1?'Just started':span(go)}</span>`:''}</p>${sign}${what}${use?`<div class="run" aria-hidden="true"><i class="${run.long?'lt':go>use?'over':''}" style="width:${Math.min(100,100*go/use).toFixed(0)}%"></i></div><p class="calm sm">${run.long?'<span class="lt">Delayed,</span> usually':'Usually'} ${about(run.usual)}</p>`:''}<p class="id">${esc(run?.on||s.id)}</p></li>`;
}
// Each gate keeps its own sign while the card around it is drawn again, so its tiles can turn from what they showed
const signs={};
function post(l){
 const el=new Map([...document.querySelectorAll('#c-bays .st')].map(e=>[e.dataset.stand,e])),still=calm.matches;for(const id in signs)if(!el.has(id)){for(const s of signs[id].children)moving.delete(s);delete signs[id]}
 const seen=l.map(s=>{if(still)return false;const b=el.get(s.id).getBoundingClientRect();return b.bottom>0&&b.top<innerHeight});let n=0;
 l.forEach((s,i)=>{let w=signs[s.id];const [word,k]=posted(s),at=el.get(s.id).querySelector('.post');if(!w){w=signs[s.id]=document.createElement('span');w.className='flap';w.setAttribute('aria-hidden','true')}
  while(w.children.length<Math.max(7,word.length)){const e=document.createElement('span');e.c=e.to=' ';e.k=e.tk='';e.on='terminal';face(e,' ','');w.append(e)}
  if(at.firstChild!==w)at.replaceChildren(w);let go=false;[...w.children].forEach((e,x)=>{if(put(e,(word[x]||' ').toUpperCase(),k,seen[i]?n*45+x*9:null))go=true});if(go)n++})}
// the newest thing that happened at a gate
function called(S){const l=S.flatMap(s=>[...(s.job?.started&&(s.gate||s.id.startsWith('job-'))?[[s.job.started,`${flightOf(s.job)||short(s.job.n,40)}, now at ${s.gate?'gate '+s.gate:'a remote gate'}.`]]:[]),...(s.last&&s.gate?[[s.last.at,`${flightOf(s.last)?flightOf(s.last)+', ':''}“${short(s.last.n,40)}” ${ENDS[s.last.how][1]} at gate ${s.gate}.`]]:[])]);return l.sort((a,b)=>b[0]-a[0])[0]?.[1]||''}
const strip=s=>{const top=s.hours.reduce((a,h)=>h.busy>a.busy?h:a,s.hours[0]);return `<div class="hrs" role="img" aria-label="How busy, hour by hour. ${top.busy?`Busiest from ${clock(at(top.at))}, at ${Math.round(top.busy*100)} percent.`:'Not used.'}">${s.hours.map((h,i)=>`<span class="hr${i>11?' lf':''}" data-tip="${clock(at(h.at))}: ${Math.round(h.busy*100)}% busy${h.wait?`, ${many(h.wait,'job')} waited over a minute`:''}"><i style="height:${h.busy?Math.max(4,h.busy*100):0}%"></i>${h.wait?'<b></b>':''}</span>`).join('')}</div><p class="ax" aria-hidden="true"><span>${clock(at(s.hours[0].at)).replace(':00','')}</span><span>${clock(at(s.hours[12].at)).replace(':00','')}</span><span>Now</span></p>`};
const told=s=>s.count?`${s.varied?s.full>=6e4?`Every gate there was at the time was busy for ${span(s.full/6e4)}.`:`At most ${s.peak} ${s.peak===1?'was':'were'} busy at once.`:s.count>1?s.full>=6e4?`${s.count===2?'Both':'All '+s.count} were busy at once for ${span(s.full/6e4)}.`:s.peak>=s.count?`${s.count===2?'Both':'All '+s.count} were busy at once, but only for a moment.`:`At most ${s.peak} of the ${s.count} ${s.peak===1?'was':'were'} busy at once.`:''} ${s.waited?`${many(s.waited,'job')} waited over a minute, the longest ${span(s.longest/6e4)}.`:s.done?'No job waited over a minute.':''}`.trim():'';
const tallyOf=s=>`<li class="dy${s.hours?'':' plain'}"><h3>${titled({...s,letter:CREW.crews.find(c=>c.id===s.id)?.letter})}</h3>${s.done||s.now?`<div class="nums"><p><b>${s.done.toLocaleString('en-US')}</b>job${s.done===1?'':'s'} done</p><p><b${s.failed?'':' class="z"'}>${s.failed}</b>failed</p><p><b>${brief(s.wait)||'–'}</b>typical wait</p>${s.hours?`<p><b>${s.busy<.005&&s.busy>0?'&lt;1':Math.round(s.busy*100)}%</b>busy</p>`:''}</div>${s.hours?strip(s):''}`:''}<p class="calm">${s.done||s.now?told(s)||(s.now?many(s.now,'job')+' running now.':''):'No jobs in that time.'}</p></li>`;
const worry=c=>{const j=c.job,who=j&&(j.cs?`<em>${esc(j.cs)}</em> `:''),box=(b,s)=>j?.f?`<button type="button" class="it c" data-f="${esc(j.f)}"><b>${esc(b)}</b><span>${s}</span></button>`:`<div class="it c"><b>${esc(b)}</b><span>${s}</span></div>`;
 return c.k==='gone'?box(c.gate?`Gate ${c.gate} is missing`:`${c.stand} is missing`,`${c.gate?'Runner '+esc(c.stand)+', last':'Last'} seen ${on(at(c.since))}.`):c.k==='line'?box(`${many(c.n,'job')} waiting for ${c.letter?'concourse '+c.letter:c.own?c.crew:c.n>1?'remote gates':'a remote gate'}`,`The first has waited ${span(t-at(c.since))}.`):c.k==='lost'?box(`No gate can take “${short(j.n,40)}”`,`${who}${esc(nm(j.repo))}. It asks for a runner ${j.labels.length?'labeled '+esc(list(j.labels.map(l=>'“'+l+'”'))):'without saying which kind'}.`):box(c.gate?`Gate ${c.gate} is delayed`:`“${short(j.n,40)}” is delayed`,`${who}${c.gate?`“${esc(short(j.n,40))}”, `:''}${esc(nm(j.repo))}. ${span(t-at(j.started))} so far, usually ${about(j.usual)}.`)};
const queued=j=>{const s=`<b>${esc(j.n)}</b><span>${j.cs?`<em>${esc(j.cs)}</em> `:''}${esc(nm(j.repo))}. ${span(t-at(j.since)).replace(/^u/,'U')}${j.group===HOSTED?', for a remote gate':j.letter?', for concourse '+j.letter:j.crew?', for '+esc(j.crew):''}.</span>`;return j.f?`<button type="button" class="it" data-f="${esc(j.f)}">${s}</button>`:j.u?`<a class="it" href="${esc(j.u)}" target="_blank" rel="noopener">${s}</a>`:`<div class="it">${s}</div>`};
const early=r=>{const s=`<b>${esc(r.n)}</b><span>${r.cs?`<em>${esc(r.cs)}</em> `:''}${esc(nm(r.repo))}. ${span(t-at(r.since)).replace(/^u/,'U')}, ${r.held?'held for another run or a person':'waiting for GitHub to start it'}.</span>`;return `<a class="it" href="${esc(r.u)}" target="_blank" rel="noopener">${s}</a>`};
function drawTerminal(){
 const c=CREW,S=c?c.crews.flatMap(g=>g.stands):[],n=k=>S.filter(s=>s.state===k).length,w=n('work'),gone=n('gone'),L=c?.line||[],A=away();
 const all=S.length,open=n('free'),known=c?.key==='ok';
 $('#c-say').innerHTML=!ready?'<span>Reaching the tower.</span>':!c?.ready&&!all&&!A.length?`<span>${c&&!c.ok?'GitHub isn’t answering.':c?'Asking GitHub.':'No gates to show.'}</span>`:`<span>${!all?'No gates of your own':known&&open===all&&all>1?`All ${all} gates are open`:known?`${w} of ${all}\u00a0gates in\u00a0use`+(gone?`, ${gone}\u00a0missing`:''):w?many(w,'gate')+' in\u00a0use':'No gate in\u00a0use'}.</span> ${A.length?`<span>${many(A.length,'job')} at ${A.length>1?'remote gates':'a remote gate'}.</span> `:''}<span>${L.length?many(L.length,'job')+' waiting.':'Nothing is waiting.'}</span>`;
 $('#c-pa').textContent=c&&linked&&c.ok?called([...S,...A]):'';
 $('#c-sub').textContent=!ready||!c?'':!linked?'The tower stopped answering. Trying again.':!c.ok?`GitHub isn’t answering${c.heard?', so this is from '+on(at(c.heard)):''}.`:c.low?'GitHub’s hourly limit is nearly used up, so this is on hold until it resets.':c.key==='none'?'Only gates seen with a job are shown. With a key, CTC can show the open and missing ones too. The README says how.':c.filling?'Still reading the last day.':'';
 $('#v-terminal').classList.toggle('lost',ready&&(!linked||!!c&&!c.ok));
 fill($('#c-bays'),c?c.crews.map(g=>`<section class="bays"><h2><span class="hall">${titled(g)}</span><span>${g.stands.filter(s=>s.state==='work').length} of ${g.stands.length} in use</span></h2><ul>${g.stands.map(gate).join('')}</ul></section>`).join('')+(A.length?`<section class="bays" id="c-away"><h2><span class="hall">${titled({id:HOSTED})}</span><span>${A.length} in use</span></h2><ul>${A.map(gate).join('')}</ul></section>`:''):'');post([...S,...A]);
 fill($('#c-day'),c?.stats.length?`<h2>The last 24 hours${c.stats.some(s=>s.hours?.some(h=>h.wait))?' <span><i class="mk"></i>a job waited over a minute</span>':''}</h2><ul class="days">${c.stats.map(tallyOf).join('')}</ul>`:'');
 const k=worries();$('#c-side').classList.toggle('quiet',!k&&!L.length&&!c?.early?.length);fill($('#c-side'),c?`<div><h2>Needs attention${k?` <span>${k}</span>`:''}</h2>${k?(c.key==='bad'?'<div class="it c"><b>GitHub turned the runner key down</b><span>Open and missing gates can’t be shown until there’s a new one.</span></div>':expiring()?`<div class="it c"><b>The runner key runs out ${new Date(c.ends).toLocaleDateString([],{month:'long',day:'numeric'})}</b><span>After that, open and missing gates can’t be shown.</span></div>`:'')+c.care.slice(0,8).map(worry).join('')+(c.care.length>8?`<p class="calm">And ${c.care.length-8} more.</p>`:''):'<p class="calm">Nothing right now.</p>'}</div><div><h2>Waiting for a gate${L.length?` <span>${L.length}</span>`:''}</h2>${L.length?L.slice(0,10).map(queued).join('')+(L.length>10?`<p class="calm">And ${L.length-10} more.</p>`:''):'<p class="calm">Every job has a gate.</p>'}</div>${c.early?.length?`<div id="c-early"><h2>Runs with no jobs yet <span>${c.early.length}</span></h2>${c.early.slice(0,5).map(early).join('')}${c.early.length>5?`<p class="calm">And ${c.early.length-5} more.</p>`:''}</div>`:''}`:'');
}
function badge(){const n=worries(),b=$('#n-care');b.hidden=!n;b.textContent=n;$('#n-terminal').hidden=ready&&!CREW;$('#n-terminal').setAttribute('aria-label','Terminal'+(n?`, ${n} ${n>1?'need':'needs'} attention`:''))}
// a flight's pull requests, a line for each project, its own project first
const pulls=f=>{const l=f.links||[],by={};if(!l.length)return '';for(const [n,u] of l)(by[u.match(/^https:\/\/[^/]+\/([^/]+\/[^/]+)\//)?.[1].toLowerCase()||f.p||'']??=[]).push([n,u]);
 return `<div><h2>Pull request${l.length>1?`s <span>${l.length}</span>`:''}</h2><ul class="prs">${Object.keys(by).sort((a,b)=>(b===f.p)-(a===f.p)||nm(a).localeCompare(nm(b))).map(r=>`<li><span>${esc(nm(r))}</span><span>${by[r].sort((a,b)=>a[0]-b[0]).map(([n,u])=>`<a href="${esc(u)}" target="_blank" rel="noopener"><span class="vh">Pull request </span>${esc(n)}</a>`).join('')}</span></li>`).join('')}</ul></div>`};
const views={
clash(id){const g=group(id);if(!g)return `<div>${back}<h2 class="big" tabindex="-1">All clear</h2><p class="why">They’re no longer in each other’s way.</p></div>`;
 const two=g.up.length>1,same=g.l.some(c=>c.same),old=g.l.filter(c=>c.kind==='under'),done=[...new Map(old.map(c=>[c.pr.k,c.pr])).values()].sort((a,b)=>b.at-a.at),it=g.n>1?'them':'it',v=g.l.every(c=>c.useful===true)?1:g.l.every(c=>c.useful===false)?0:null;
 return `<div>${back}<p class="calm">${dot(g.p)}${esc(nm(g.p))}</p><h2 class="big" tabindex="-1" style="margin-top:6px">${esc(topic(g))}</h2><p class="why">${two?(same?'They’re working in the same folder, so one can overwrite the other’s work.':'Each has its own copy. The one that lands second has to fit around the first, or it can undo it.'):`Another change to ${it} landed after this agent started, and it hasn’t picked that up yet.`}</p></div><div><h2>What you can do</h2><p class="calm">${two?(same?'Ask one of them to wait until the other is done.':'Let one land first, then ask the other to update before it lands.'):'Ask it to update before it lands.'} Nobody has been told, and nothing is on hold.</p></div><div><h2>In the air</h2>${g.up.map(i=>by[i]).sort((a,b)=>(a.due||1e9)-(b.due||1e9)).slice(0,5).map(f=>item(f,esc(phase(f)[3]||NOW[phase(f)[1]])+'. '+arrival(f)+'.')).join('')}${g.up.length>5?`<p class="calm">And ${g.up.length-5} more, marked on the scope.</p>`:''}</div>${done.length?`<div><h2>Already landed</h2><ul class="ld two">${done.slice(0,6).map(p=>`<li><time>${when((p.at-day0)/6e4)}</time>${link(p.u,p.n)}</li>`).join('')}</ul></div>`:''}<div><h2>${g.n>1?'Files':'File'}</h2><ul class="files">${g.files.slice(0,8).map(p=>`<li>${esc(p)}</li>`).join('')}</ul>${g.n>8?`<p class="calm">And ${g.n-8} more.</p>`:''}</div>${may?`<div><h2>Was this worth telling you?</h2><div class="tries">${[['Yes',1],['False alarm',0]].map(([w,n])=>`<button type="button" data-mark="${n}" aria-pressed="${v===n}">${w}</button>`).join('')}</div><p class="note calm" role="status">${markErr||(v===null?'':'Noted, and kept on record.')}</p></div>`:''}`},
home(){const h=holding(),bad=F.filter(f=>phase(f)[3]&&up(phase(f))),lt=F.filter(f=>late(f)&&!phase(f)[3]).sort((a,b)=>a.first-b.first),l=ended('land'),x=ended('stop');
 return `${h.length>3?`<p class="calm">And ${h.length-3} more on the board.</p>`:''}${groups.length?`<div><h2>Careful <span>${groups.length}</span></h2>${groups.slice(0,4).map(caution).join('')}</div>`:''}${warnings()}${bad.length?`<div><h2>Stuck <span>${bad.length}</span></h2>${bad.slice(0,4).map(f=>item(f,esc(nm(f.p))+'. '+esc(phase(f)[2])+' '+when(phase(f)[0])+'.',1)).join('')}</div>`:''}${lt.length?`<div><h2>Running late <span>${lt.length}</span></h2>${lt.slice(0,4).map(f=>item(f,esc(nm(f.p))+'. Was due '+when(f.first)+(f.due?', now '+when(f.due):'')+'.',1)).join('')}</div>`:''}${x.length?`<div><h2>Stopped today <span>${x.length}</span></h2>${x.slice(0,3).map(f=>item(f,esc(nm(f.p))+'. '+esc(phase(f)[2])+' at '+clock(phase(f)[0])+'.')).join('')}</div>`:''}<div><h2>Landed today <span>${l.length}</span></h2>${l.length?`<ul class="ld">${l.slice(0,7).map(f=>`<li><time>${clock(phase(f)[0])}</time><button type="button" data-f="${esc(f.id)}">${dot(f.p)}${esc(f.n)}</button><span${gap(f,phase(f))<-GRACE?' class="lt"':''}>${off(f)||'took '+took(f)}</span></li>`).join('')}</ul>${l.length>7?'<a class="txt" style="display:inline-flex;align-items:center" href="#board" data-all="1">See all '+l.length+'</a>':''}`:'<p class="calm">Nothing yet.</p>'}</div>`},
flight(id){const f=by[id];if(!f)return gone('This flight');const s=phase(f);
 return `<div>${back}<p class="sign">${sign(f)}${also(f)}</p><p class="calm">${dot(f.p)}${esc(nm(f.p))}</p><h2 class="big" tabindex="-1" style="margin-top:6px">${esc(f.n)}</h2></div><div><p class="eta">${arrival(f,s)}</p>${f.stale?`<p>${esc(f.on)} has gone quiet, so this may be out of date.</p>`:`${why(f,s)?`<p>${why(f,s)}</p>`:''}`}</div><!--asks-->${groupOf(id)?`<div>${caution(groupOf(id))}</div>`:''}<dl><dt>Status</dt><dd>${esc(s[3]||NOW[s[1]])}</dd>${f.at?`<dt>Working on</dt><dd>${esc(f.at)}</dd>`:''}<dt>Machine</dt><dd>${esc(f.on||'Not known, only seen on GitHub')}</dd><dt>Agent</dt><dd>${esc(f.by)}${f.via?', in '+VIA[f.via]:''}</dd>${f.help&&up(s)?`<dt>With it</dt><dd>${helpers(f.help)} working</dd>`:''}<dt>${up(s)?'In the air':'Took'}</dt><dd>${up(s)?span(t-begun(f)):took(f)}</dd>${serving(id).length?`<dt>Checks</dt><dd>${serving(id).slice(0,4).map(([j,s])=>`<span class="sv">${j.u?link(j.u,j.n):esc(j.n)}, ${esc(s)}</span>`).join('')}${serving(id).length>4?`<span class="sv">and ${serving(id).length-4} more</span>`:''}</dd>`:''}</dl>${pulls(f)}<div><h2>So far</h2><ul class="log">${[...f.ph.map(p=>[p[0],p[1]==='hold'?'Stopped to ask you':p[2]]),...(f.told||[]).map(a=>[a[0],'You answered “'+a[1]+'”'])].sort((a,b)=>a[0]-b[0]).map(p=>`<li><time>${when(p[0])}</time><span>${esc(p[1])}</span></li>`).join('')}</ul></div>${opens(f)?`<p class="links">${link(f.u,'Open in '+VIA[f.via])}</p>`:''}`},
project(id){if(!P[id])return gone(nm(id));const a=F.filter(f=>f.p===id&&up(phase(f))).sort((a,b)=>rank(a)-rank(b)||(a.due||1e9)-(b.due||1e9)||aloft(a)-aloft(b)),l=ended('land').filter(f=>f.p===id);
 return `<div>${back}<h2 class="big" tabindex="-1">${dot(id)}${esc(nm(id))}</h2><p class="why">${a.length?(a.length===1?'One plane':a.length+' planes')+' in the air':'Nothing in the air'}${l.length?', '+l.length+' landed today':''}.</p></div>${groups.some(g=>g.p===id)?`<div>${groups.filter(g=>g.p===id).map(caution).join('')}</div>`:''}${a.length?`<div>${a.map(f=>item(f,esc((phase(f)[3]||NOW[phase(f)[1]]))+'. '+arrival(f)+'.',phase(f)[3]||late(f))).join('')}</div>`:''}${l.length?`<div><h2>Landed today</h2><ul class="ld">${l.slice(0,12).map(f=>`<li><time>${clock(phase(f)[0])}</time><button type="button" data-f="${esc(f.id)}">${esc(f.n)}</button><span${gap(f,phase(f))<-GRACE?' class="lt"':''}>${off(f)||'took '+took(f)}</span></li>`).join('')}</ul></div>`:''}`}};
const panel=$('#panel'), turn=$('#turn'), narrow=()=>innerWidth<=1120;
function fill(el,h){if(el.h===h)return;const d=el.contains(document.activeElement)&&document.activeElement.dataset,k=d&&['f','c','mark','go'].find(k=>d[k]!==undefined),v=k&&d[k];el.innerHTML=el.h=h;if(k)el.querySelector(`[data-${k}="${CSS.escape(v)}"]`)?.focus({preventScroll:true})}
const [pTop,pAsk,pRest]=['part','','part'].map(c=>{const d=document.createElement('div');d.className=c;panel.append(d);return d});pAsk.innerHTML='<h2>Needs you</h2><div class="asks"></div><p class="calm">Nothing right now.</p>';
function drawPanel(){
 const at=sel.k==='flight'&&by[sel.id]&&sel.id,[a,b]=views[sel.k](sel.id).split('<!--asks-->'),thin=narrow(),l=asked(),here=at?l.filter(c=>c.f.id===at):thin?[]:l;
 fill(pTop,b===undefined?sel.k==='home'?'':a:a);fill(pRest,b===undefined?sel.k==='home'?a:'':b);
 place(turn,thin?l.filter(c=>!here.includes(c)):[]);place(pAsk.children[1],here);pAsk.classList.toggle('alone',!!at);pAsk.hidden=at?!here.length:sel.k!=='home'||thin&&l.length>0;pAsk.children[2].hidden=l.length>0;
}

let markErr='';
async function mark(n){const g=group(sel.id);if(!g)return;const now=g.l.every(c=>c.useful===!!n)?null:!!n;
 try{const r=await fetch('mark',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ids:g.l.map(c=>c.id),useful:now})}),j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'The tower didn’t take it. Try again.');markErr='';for(const c of g.l)c.useful=now}catch(e){markErr=e instanceof TypeError?'The tower didn’t answer. Try again.':esc(e.message)}tick(0,true)}

// ---- fuel: one gauge for each subscription, the one in most trouble first
const on=m=>m<1440?when(m):day(m)+' '+clock(m), BAD=['empty','critical','low','short'], whole=n=>Math.floor(n).toLocaleString('en-US');
const spare=k=>k.level==='empty'&&k.credits>=1, worst=k=>k.limits.find(l=>l.id===k.by);
const dial=k=>{const a=Math.PI*(1-k.left/100),x=Math.cos(a),y=Math.sin(a);return `<svg width="34" height="21" viewBox="-17 -17 34 21" aria-hidden="true"><path class="rim" d="M-14 0A14 14 0 0 1 14 0"/>${k.left>=1?`<path class="lvl" d="M-14 0A14 14 0 0 1 ${(14*x).toFixed(1)} ${(-14*y).toFixed(1)}"/>`:''}<path class="pin" d="M0 0 ${(9.5*x).toFixed(1)} ${(-9.5*y).toFixed(1)}"/><circle r="2.2"/></svg>`};
const trouble=k=>{const l=worst(k),of=l.name?` for ${l.name}`:'';return k.level==='empty'?`${k.name} is out of fuel${of}`:k.level==='short'?`${k.name} won’t last until it refills${of&&', '+of.slice(1)}`:`${k.name} is down to ${l.left}%${of}`};
const outlook=l=>[l.dry?`Runs out about ${on(at(l.dry))} at this pace.`:'',l.resets?`Refills ${on(at(l.resets))}.`:''].filter(Boolean).join(' ');
const room=()=>innerWidth>1500?5:innerWidth>1000?3:1; // how many fit in the header. The rest are a number, and one tap away
function gauges(){
 const el=$('#fuel'),n=room(),l=side.fuel.filter(k=>k.level);el.hidden=!l.length;if(!l.length)return;
 const h=l.slice(0,n).map(k=>`<span class="tank ${k.level}"><span class="nm">${esc(k.name)}</span>${dial(k)}<b>${k.left}%</b></span>`).join('')+(l.length>n?`<span class="more">+${l.length-n}</span>`:'');if(el.h!==h)el.innerHTML=el.h=h;
 el.setAttribute('aria-label','Fuel. '+l.map(k=>`${k.name} ${k.left}% left`).join(', '));el.setAttribute('aria-pressed',String(sel.k==='fuel'));
}
const warnings=()=>{const l=side.fuel.filter(k=>BAD.includes(k.level));return l.length?`<div><h2>Low on fuel <span>${l.length}</span></h2>${l.slice(0,4).map(k=>`<button type="button" class="it c${k.level==='empty'?' out':''}" data-go="fuel"><b>${esc(trouble(k))}</b><span>${spare(k)?'Running on its credits. ':''}${outlook(worst(k))}</span></button>`).join('')}</div>`:''};
const SPAN=m=>m===10080?'Week':m%1440===0?m/1440+' days':m%60===0?m/60+' hours':m+' min';
views.fuel=()=>{const l=side.fuel.filter(k=>k.level),x=side.fuel.filter(k=>!k.level);
 return `<div>${back}<h2 class="big" tabindex="-1">Fuel</h2><p class="why">What’s left of each subscription. Machines on the same account share a tank.</p></div>${l.map(k=>`<div class="tk"><h2>${esc(k.name)}</h2>${k.limits.map(m=>`<div class="lim ${m.level||''}"><p><span>${esc((m.name?m.name+', ':'')+(m.name?SPAN(m.mins).toLowerCase():SPAN(m.mins)))}</span><b>${m.left}% left</b></p><div class="bar2" aria-hidden="true"><i style="width:${m.left}%"></i></div><p class="calm">${m.level==='empty'?'Empty. ':''}${outlook(m)||(m.left===100?'Full.':'')}${m.paced&&!m.dry?' It lasts at this pace.':''}</p></div>`).join('')}${k.credits>=1?`<p class="calm">${spare(k)?'Running on credits':'Credits in reserve'}: ${whole(k.credits)}.</p>`:''}${t-at(k.read)>30?`<p class="calm">Last read ${on(at(k.read))}.</p>`:''}</div>`).join('')}${x.length||side.dark.length?`<div><h2>No reading</h2>${x.map(k=>`<p class="calm">${esc(k.name)}. Last read ${new Date(k.read).toLocaleDateString([],{month:'short',day:'numeric'})}. It has refilled since.</p>`).join('')}${side.dark.length?`<p class="calm">${esc(list(side.dark))} ${side.dark.length>1?'don’t':'doesn’t'} say what’s left.</p>`:''}</div>`:''}`};

// ---- the board: split flaps, like an old departure board. The gates' signs use them too
// A tile shows one letter. To change, its top half falls over the hinge again and again, through the letters in order, until the right one is up.
const DRUM=' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:', FAR=14, moving=new Set(), rowEls={};
const face=(e,c,k)=>{e.dataset.ch=c;e.dataset.k=k}, tiles=n=>`<span class="flap" aria-hidden="true">${'<span></span>'.repeat(n)}</span>`;
const settle=s=>{moving.delete(s);s.c=s.to;s.k=s.tk;s.path=null;face(s,s.c,s.k);s.textContent=''};
// c is the letter, k its color. No wait means no turning: for reduced motion, and rows you can't see
function put(s,c,k,wait){
 if(s.to===c&&s.tk===k&&!(s.path&&wait===null))return false;
 s.to=c;s.tk=k;if(wait===null||s.c===c&&(c===' '||s.k===k)){settle(s);return false}
 const a=DRUM.indexOf(s.c),b=DRUM.indexOf(c),z=DRUM.length,n=a<0||b<0?1:Math.min(FAR,(b-a+z)%z||1);
 if(!s.path)s.at=performance.now()+wait;else s.at=performance.now();
 s.path=Array.from({length:n},(_,i)=>i===n-1?c:DRUM[(b-n+1+i+z)%z]);s.i=-1;s.v=50+Math.random()*14;moving.add(s);return true}
let drawn=0;
function flutter(n){
 if(n-drawn<12)return;drawn=n; // about 60 times a second is plenty, even on a faster screen
 for(const s of moving){
  if(calm.matches||view!==(s.on||'board')){settle(s);continue}
  const d=n-s.at,e=s.path.length-1;if(d<0)continue;let i=Math.floor(d/s.v),p=d/s.v-i;if(i>=e){i=e;p=(d-e*s.v)/150;if(p>=1){settle(s);continue}}
  if(!s.firstChild)s.innerHTML='<i></i><i class="lo"></i><i></i>';const [hi,lo,leaf]=s.children;
  if(i!==s.i){if(i){s.c=s.path[i-1];s.k=s.tk}s.i=i;s.half=0;face(hi,s.path[i],s.tk);face(lo,s.c,s.k);face(leaf,s.c,s.k);leaf.className='leaf'}
  const q=Math.cos(Math.PI*Math.pow(p,1.4));if(q<0&&!s.half){s.half=1;face(leaf,s.path[i],s.tk);leaf.className='leaf lo'}
  leaf.style.transform=`scaleY(${Math.max(.02,Math.abs(q)).toFixed(3)})`;const g=q<0?14-q*12:32+(1-q)*26;leaf.style.backgroundColor=`rgb(${g|0},${g+5|0},${g+10|0})`}
}
// the words beside the tiles turn over once, when a row gets a different flight
function swap(e,was,wait){
 e.querySelector('.was')?.remove();const o={duration:150,delay:wait,fill:'both',easing:'ease-in'},x=e.firstChild;
 if(was){const w=document.createElement('i');w.className='was';w.setAttribute('aria-hidden','true');w.dataset.w=was;e.append(w);w.animate([{transform:'translateY(-50%) scaleY(1)'},{transform:'translateY(-50%) scaleY(0)'}],o).onfinish=()=>w.remove()}
 x.getAnimations().forEach(a=>a.cancel());x.animate([{transform:'scaleY(0)'},{transform:'scaleY(1)'}],{...o,delay:wait+150,fill:'backwards',easing:'ease-out'})}
const RANK={hold:0,check:2,air:3,line:4,stop:5,land:6}, rank=f=>phase(f)[3]||late(f)?1:RANK[phase(f)[1]];
// the arrival time, and the few words under it
const lands=(f,s)=>s[1]==='land'||s[1]==='stop'?s[0]:s[1]==='hold'?null:f.due||null;
const note=(f,s)=>{const m=lands(f,s),d=m!==null&&m<0?' '+day(m):'';if(s[1]==='land')return (gap(f,s)===null?'Landed':arrival(f,s).split(',')[0]+', landed')+d;if(s[1]==='stop')return 'Stopped'+d;if(s[1]==='hold')return 'Waiting for '+span(t-s[0]);return late(f,s)?'<span class="lt">Late</span>, was '+when(f.first):f.due?'ETA'+d:f.first?'ETA not known':'ETA not known yet'};
const few=f=>{const l=prs(f);return l.slice(0,2).join(', ')+(l.length>2?' +'+(l.length-2):'')};
const tx=c=>`<span class="tx ${c}"><span></span></span>`, spoken='<span class="vh"></span>';
function newRow(f){const r=document.createElement('tr');r.dataset.f=f.id;
 r.innerHTML=`<td><b class="vh"></b>${tiles(Math.max(7,f.cs.length))}${tx('pr')}</td><td>${tx('job')}</td><td>${tx('pj')}</td><td>${tx('by')}${tx('on')}</td><td>${spoken}${tiles(9)}</td><td>${spoken}${tiles(8)}<span aria-hidden="true">${tx('nt')}</span></td>`;
 r.w=[...r.querySelectorAll('.flap')].map(w=>[...w.children]);r.w.flat().forEach(s=>{s.c=s.to=' ';s.k=s.tk='';face(s,' ','')});r.x=[...r.querySelectorAll('.tx')];r.v=[...r.querySelectorAll('.vh')];return r}
function drawBoard(){
 const l=F.filter(f=>{const s=phase(f);return up(s)||s[0]>=0&&(boardAll||t-s[0]<60)}).sort((a,b)=>{const x=phase(a),y=phase(b);return rank(a)-rank(b)||(up(x)?(a.due||1e9)-(b.due||1e9)||aloft(a)-aloft(b):y[0]-x[0])});
 const body=$('#rows'),old=[...body.children],still=calm.matches,moved=old.length!==l.length||l.some((f,i)=>old[i].dataset.f!==f.id),on=document.activeElement;
 // what each place on the board shows now. A row that lands in a new place turns over from that, so the board changes where it stands
 const was=moved&&!still?old.map(r=>({r,w:r.w.map(w=>w.map(s=>[s.c,s.k])),x:r.x.map(e=>e.firstChild.textContent)})):[];
 const keep=new Set(l.map(f=>f.id));for(const k in rowEls)if(!keep.has(k)){rowEls[k].w.flat().forEach(s=>moving.delete(s));rowEls[k].remove();delete rowEls[k]}$('#none').hidden=l.length>0;$('#rows').parentNode.hidden=!l.length;
 const say=l.map((f,i)=>{const r=rowEls[f.id]||(rowEls[f.id]=newRow(f)),s=phase(f),bad=s[3]||late(f,s)||s[1]==='stop',m=lands(f,s);
  [few(f),`<button type="button" data-f="${esc(f.id)}">${esc(f.n)}</button>`,dot(f.p)+esc(nm(f.p)),esc(f.by),esc(f.on||(f.by==='Not known'?'':'Not known')),note(f,s)].forEach((x,k)=>{const e=r.x[k].firstChild;if(e.h!==x)e.innerHTML=e.h=x});
  [f.cs,s[3]?'Failed':late(f,s)?'Delayed':s[1]==='hold'?'Needs you':NOW[s[1]],plain(arrival(f,s))].forEach((x,k)=>{if(r.v[k].textContent!==x)r.v[k].textContent=x});
  if(body.children[i]!==r)body.insertBefore(r,body.children[i]||null);
  return [[f.cs,''],[s[3]?'FAILED':late(f,s)?'DELAYED':WORD[s[1]],bad?'care':s[1]==='hold'?'you':''],[m===null?'':clock(m).padStart(8),late(f,s)?'care':'']]});
 if(moved&&on!==document.activeElement&&body.contains(on))on.focus({preventScroll:true});
 const seen=still?null:l.map(f=>rowEls[f.id].getBoundingClientRect()).map(b=>b.bottom>0&&b.top<innerHeight),each=still?0:Math.min(45,700/(seen.filter(Boolean).length||1));let n=0;
 l.forEach((f,i)=>{const r=rowEls[f.id],see=!still&&seen[i],b=was[i],wait=see?n*each:null,fresh=moved&&!still&&b?.r!==r;let go=false;
  if(fresh&&see){r.w.forEach((w,j)=>w.forEach((s,k)=>{const [c,q]=b?.w[j]?.[k]||[' ',''];moving.delete(s);s.path=null;s.textContent='';s.c=s.to=c;s.k=s.tk=q;face(s,c,q)}));r.x.forEach((e,k)=>{const o=b?.x[k]||'';if(o!==e.firstChild.textContent){swap(e,o,wait);go=true}})}
  r.w.forEach((w,j)=>w.forEach((s,k)=>{if(put(s,(say[i][j][0][k]||' ').toUpperCase(),say[i][j][1],wait===null?null:wait+k*9))go=true}));if(go)n++});
}

// ---- live
function take(m){
 skew=m.now-Date.now();if('may' in m)may=m.may;if(m.v){if(!seen)seen=m.v;else if(seen!==m.v&&![...cards.values()].some(c=>c.busy||c.querySelector('input:checked')||c.querySelector('textarea')?.value))return void location.reload()}if(m.all)raw.clear();for(const f of m.flights||[])raw.set(f.id,f);for(const k of m.gone||[])raw.delete(k);
 if(m.machines)side={machines:m.machines,fuel:m.fuel||[],dark:m.dark||[],github:m.github};linked=true;const first=!ready;ready=true;if(m.clashes)CLASH=m.clashes;if('crew' in m)CREW=m.crew;if(first||m.all||m.flights||m.gone)load();else if(m.clashes)regroup();tick(0,first?'jump':true);
}
function load(){
 day0=midnight();t=(Date.now()+skew-day0)/6e4;
 F=[...raw.values()].map(f=>({...f,ph:f.ph.map(p=>[(p[0]-day0)/6e4,...p.slice(1)]),...Object.fromEntries(['due','slow','first','late'].map(k=>[k,f[k]?(f[k]-day0)/6e4:null])),told:f.told?.map(a=>[(a[0]-day0)/6e4,a[1]])})).filter(f=>{P[f.p]={n:nm(f.p),c:f.c};const s=f.ph.at(-1);return up(s)||s[0]>=0});by=Object.fromEntries(F.map(f=>[f.id,f]));
 if(sel.k==='project'&&!P[sel.id])P[sel.id]={n:nm(sel.id),c:'#9fb0c3'};
 regroup();
}
let es,lost;function connect(){es=new EventSource('live');es.onmessage=e=>{clearTimeout(lost);lost=setTimeout(drop,25e3);take(JSON.parse(e.data))};es.onerror=()=>{drop();if(es.readyState===2)setTimeout(connect,4000)}}
const drop=()=>{if(linked||!ready){linked=false;tick(0,true)}};

// ---- time
function tick(dt,force){
 {const c=clock(t),x=c+Math.floor(t*60%60),e=$('#clock');if(e.h!==x){e.h=x;const [m,z]=c.split(' ');const cell=x=>x.replace(/\d/g,'<i>$&</i>');e.innerHTML=`${cell(m)}<small aria-hidden="true">:${cell(String(Math.floor((t%1+1)%1*60)).padStart(2,'0'))}</small>\u00a0${z}`}}
 const s=Math.floor(t)+F.map(f=>f.id+phase(f)[1]+phase(f)[2]+f.stale+f.due+f.cs+(f.links||[]).length+(f.help||0)+(f.ask?f.ask.id+JSON.stringify(f.ask.sent||0):'')).join()+JSON.stringify([sel,CLASH,markErr,boardAll,linked,narrow(),room(),side.machines.map(m=>[m.heard>0,m.quiet,m.ok,m.cant]),side.github.ok,side.fuel,side.dark,view==='terminal'?CREW:[worries(),!CREW,sel.k==='flight'&&serving(sel.id)]]);
 if(s!==sig||force){sig=s;head();gauges();const grew=key();if(grew&&view==='tower'&&innerWidth>1120)layout();crew(force==='jump');tags();if(view==='board')drawBoard();badge();if(view==='terminal')drawTerminal();drawPanel()}
 if(view==='tower')move(dt);
}
let last=0;
function frame(n){const gap=(n-last)/1000||0,dt=Math.min(.1,gap);last=n;t=(Date.now()+skew-day0)/6e4;requestAnimationFrame(frame);if(midnight()!==day0&&ready)load();tick(dt,gap>300?'jump':false);if(moving.size)flutter(n)}
function choose(s){sel=s;markErr='';if(view!=='tower'){location.hash='tower';show('tower')}if(document.activeElement&&panel.contains(document.activeElement))document.activeElement.blur();tick(0,true);const h=panel.querySelector('h2.big');if(h)h.focus({preventScroll:true});
 const b=panel.getBoundingClientRect(),behavior=calm.matches?'auto':'smooth';if(s.k!=='home'&&(b.top>innerHeight*.6||b.top<-40))panel.scrollIntoView({behavior,block:'start'});else if(!narrow()&&scrollY)scrollTo({top:0,behavior});else if(s.k==='home'&&narrow()&&$('#radar').getBoundingClientRect().top<0)$('#radar').scrollIntoView({behavior,block:'start'})}

// ---- wiring
document.addEventListener('click',e=>{const q=s=>e.target.closest(s);let b;
 if(b=q('[data-send]'))return void b.closest('.ask').send();
 if(b=q('[data-c]'))return choose({k:'clash',id:b.dataset.c});if(b=q('[data-mark]'))return void mark(+b.dataset.mark);
 if(q('[data-all]')){boardAll=true;seg();return}
 if(b=q('[data-p]'))return choose(sel.k==='project'&&sel.id===b.dataset.p?{k:'home'}:{k:'project',id:b.dataset.p});if(b=q('[data-go]'))return choose({k:b.dataset.go});if(b=q('[data-f]'))return choose({k:'flight',id:b.dataset.f});
 if(b=q('[data-b]')){boardAll=b.dataset.b==='all';seg();tick(0,true)}});
const seg=()=>document.querySelectorAll('[data-b]').forEach(x=>x.setAttribute('aria-pressed',String((x.dataset.b==='all')===boardAll)));
function show(v){view=v;for(const k of ['tower','board','terminal'])$('#v-'+k).hidden=k!==v;document.querySelectorAll('nav a').forEach(a=>a.hash==='#'+v?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));if(v==='tower')layout();tick(0,true);scrollTo(0,0)}
const spot=()=>location.hash==='#crew'?'terminal':['board','terminal'].find(k=>location.hash==='#'+k)||'tower', route=()=>{const n=spot(),w=location.hash==='#wall';if(n!==view||w!==wall){wall=w;document.documentElement.classList.toggle('wall',w);$('#full').setAttribute('aria-pressed',String(w));if(w)sel={k:'home'};show(n)}};addEventListener('hashchange',route);
// for a screen on the wall: the whole screen, larger words, nothing but the scope. The address ending in #wall opens it like that
const full=()=>{if(wall){if(document.fullscreenElement)document.exitFullscreen();location.hash='tower'}else{document.documentElement.requestFullscreen?.().catch(()=>{});location.hash='wall'}};$('#full').onclick=full;
document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement&&wall)location.hash='tower'});
new ResizeObserver(()=>{if(view==='tower'&&Math.abs($('#radar').clientWidth-W)>1){layout();tick(0,true)}}).observe($('#radar'));addEventListener('resize',()=>{if(view==='tower'&&innerWidth>1120){layout();tick(0,true)}});document.fonts.ready.then(()=>{if(view==='tower')layout();tick(0,true)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(sel.k!=='home')choose({k:'home'});else if(wall)full()}else if((e.key==='f'||e.key==='F')&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.target.closest('input,textarea,select'))full()});
window.tower={get turning(){return moving.size},choose,take,get t(){return t},get sel(){return sel},get F(){return F},phase,planes:()=>Object.values(pl).filter(o=>!o.gone&&!o.out).map(o=>({id:o.f.id,x:o.x,y:o.y,r:o.r,g:o.g,ang:o.ang,off:wrap(o.ang-Math.atan2(o.y-cy,o.x-cx)-Math.PI/2),down:o.wait===0,name:o.la>.5&&!o.tx?o.lb:null,cs:o.f.cs})),get size(){return size},get landed(){return pulse.k<3.2?down:null},get sweep(){return sweep},overlaps(){const a=tower.planes().filter(p=>!p.down),r=[];a.forEach((p,i)=>a.slice(i+1).forEach(q=>{if(Math.hypot(p.x-q.x,p.y-q.y)<19*size)r.push(p.id+' / '+q.id)}));return r}};
wall=location.hash==='#wall';document.documentElement.classList.toggle('wall',wall);$('#full').setAttribute('aria-pressed',String(wall));show(spot());connect();requestAnimationFrame(n=>{last=n;frame(n)});
