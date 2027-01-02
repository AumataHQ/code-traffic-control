const $=s=>document.querySelector(s), calm=matchMedia('(prefers-reduced-motion: reduce)');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
// Flight arithmetic uses elapsed minutes from one fixed origin. Only labels and
// calendar membership use the viewer's zone, including on 23- and 25-hour days.
const day0=new Date().setHours(0,0,0,0), at=x=>(x-day0)/6e4, instant=m=>day0+Math.round(m*6e4);
const zonePicker=$('#time-zone'), zoneKey='ctc.timeZone', deviceZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
const zones=new Set(['UTC',...(Intl.supportedValuesOf?.('timeZone')||['America/Los_Angeles','America/New_York','Asia/Tokyo','Australia/Sydney','Europe/London'])]);
zones.add(deviceZone());
zonePicker.add(new Option('Automatic',''));
for(const zone of zones)zonePicker.add(new Option(zone.replaceAll('_',' '),zone));
let timeZone, calendar, dialTime, weekday, today;
function setZone(value){
 const device=deviceZone();
 zonePicker.value=zones.has(value)?value:'';
 timeZone=zonePicker.value||device;
 zonePicker.options[0].text='Automatic ('+device.replaceAll('_',' ')+')';
 zonePicker.title='Time zone: '+zonePicker.selectedOptions[0].text;
 $('#zone-name').textContent=(zonePicker.value?'':'Auto · ')+timeZone.split('/').pop().replaceAll('_',' ');
 calendar=new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'numeric',day:'numeric'});
 dialTime=new Intl.DateTimeFormat('en-US',{timeZone,hour:'numeric',minute:'2-digit',hour12:true});
 weekday=new Intl.DateTimeFormat([],{timeZone,weekday:'short'});
}
function readZone(){try{return localStorage.getItem(zoneKey)}catch{return null}}
setZone(readZone());
today=calendar.format(Date.now());
const isToday=m=>calendar.format(instant(m))===today;
const clock=m=>dialTime.format(instant(m)).replace(/\s/,' ');
const day=m=>weekday.format(instant(m)), when=m=>isToday(m)?clock(m):day(m)+' '+clock(m);
const WORD={air:'BUILDING',check:'CHECKS',line:'WAITING',hold:'NEEDS YOU',land:'LANDED',stop:'STOPPED'};
const NOW={air:'Building',check:'In checks',line:'Waiting',hold:'Waiting for you',land:'Landed',stop:'Stopped'};
const SAY={air:'building',check:'in checks',line:'waiting',hold:'needs you',land:'landed',stop:'stopped'};
// every flight the tower knows about, and the machines it hears from.
const raw=new Map(), P={}, GRACE=15; // due is the ETA now. Early and late are judged by the first one: more than 15 minutes before it, or past the time the tower counts as late
let skew=0,F=[],by={},side={machines:[],fuel:[],dark:[],github:{ok:true}},linked=false,ready=false;
let t=at(Date.now()),sel={k:'home'},boardAll=false,view='tower',sig='';
const phase=(f,at=t)=>{let r=null;for(const p of f.ph)if(p[0]<=at+.05)r=p;return r||f.ph[0]};
let CLASH=[];const up=s=>!!s&&s[1]!=='land'&&s[1]!=='stop';
const span=m=>{m=Math.max(0,Math.floor(m));return m<1?'under a minute':m<60?m+' min':m<1440?Math.floor(m/60)+' h'+(m%60?' '+m%60+' min':''):Math.floor(m/1440)+(m<2880?' day':' days')};
const took=f=>{const m=phase(f)[0]-begun(f);return m<1?'1 min':span(m)};
const aloft=f=>f.ph[0][0], begun=f=>(f.ph.find(p=>p[1]==='air')||f.ph[0])[0];
const late=(f,s=phase(f))=>!!(f.late!=null&&up(s)&&s[1]!=='hold'&&!f.stale&&t>f.late), gap=(f,s)=>f.first!=null?Math.floor(f.first)-Math.floor(s[0]):null, over=(f,s)=>f.late!=null&&s[0]>f.late&&gap(f,s)<-GRACE;
const off=(f,s=phase(f))=>{const d=gap(f,s);return d===null?'':d>GRACE?span(d)+' early':over(f,s)?span(-d)+' late':'on time'};
const arrival=(f,s=phase(f))=>{
 if(s[1]==='land'){const d=gap(f,s);return d===null?'Landed '+when(s[0]):(d>GRACE?'<span class="er">Early</span>':over(f,s)?'<span class="lt">Late</span>':'On time')+', landed '+when(s[0])}
 if(s[1]==='stop')return 'Stopped '+when(s[0]);if(s[1]==='hold')return 'Waiting for you, '+span(t-s[0]);
 return (late(f,s)?'<span class="lt">Late</span>, '+(f.due!=null?'now ':''):'')+(f.due!=null?'ETA '+when(f.due):f.first!=null?'ETA not known':'ETA not known yet')};
const FROM={'this session':n=>`its last ${n} turns`,'this agent on this project':n=>`${n} past jobs by this agent on this project`,'this agent on any project':n=>`${n} past jobs by this agent`,'any agent':n=>`${n} past jobs by any agent`,'pull requests in this project':n=>`${n} past pull requests in this project`,'pull requests in any project':n=>`${n} past pull requests`};
const same=(a,b)=>Math.floor(a)===Math.floor(b), firstly=f=>'The first ETA was '+when(f.first)+'.';
const why=(f,s=phase(f))=>{
 if(s[1]==='hold')return f.first!=null?'The clock stops while it waits for you.':'';if(s[1]==='stop')return '';
 if(s[1]==='land'){if(f.first==null)return '';const o=off(f,s),d=gap(f,s);return (o==='on time'?'On time.':o[0].toUpperCase()+o.slice(1)+'.')+' '+firstly(f)+(o==='on time'&&d<-GRACE?' Work like this often takes that long.':'')}
 if(f.first==null)return !f.ph.some(p=>p[1]==='air')&&f.on?'It gets an ETA when it takes off.':'There isn’t enough past work like this to go on yet.';
 const was=f.due!=null&&same(f.due,f.first)?'':firstly(f)+' ';
 if(f.due==null)return (late(f,s)?'It’s taking longer than most work like this. ':'')+was+'It has run longer than nearly all past work, so there’s nothing to judge it by.';
 return (late(f,s)?'It’s taking longer than most work like this. ':'')+was+(t>f.due?'Due any minute. ':f.slow!=null&&!same(f.slow,f.due)?'About 5 in 6 like it are done by '+when(f.slow)+'. ':'')+'Based on '+(FROM[f.basis?.[0]]?.(f.basis[1])||'past work')+(was?' that ran at least this long':'')+'.'};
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
 // Keep W at zero while hidden so the observer repaints even if the old width returns. The outer lights need R >= 1.
 W=$('#radar').clientWidth;if(W<8){W=0;return}
 const oldR=R,oldLane=R&&[inn(0),out(0)],st=$('#stage'),wide=innerWidth>1120;st.classList.remove('corner');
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
 crew(true,oldLane);
 for(const k in pl){
  const o=pl[k];o.tx=o.lw=o.spot=undefined;
  if(!o.gone&&o.th!==null){
   if(o.g!==0&&o.wait!==0&&oldR!==R)o.r=goal(o);
   arc(o);
  }
 }
 sig='';
}
// how big a plane can be, so the fullest zone still has room
function fit(n,jump){
 // Even equal speeds can pass at different radii. Reserve room for two
 // jets without resizing them mid-pass when an airspeed changes.
 // Leave the 9px tick marks and 4px padding on both sides of the lane.
 const across=n[0]>1?((1-ZONE[0][0])*R-9-2*4)/(2*11+26):Infinity;
 const top=R<220?.85:R<300?1.05:R<400?1.2:Math.min(2.6,Math.max(1.25,R/(wall?300:370))),z=Math.min(top,across,...n.map((c,i)=>c?Math.sqrt(Math.PI*(ZONE[i][1]**2-ZONE[i][0]**2)*R*R*.56/c)/36:9));
 if(jump||z<aim||z>aim*1.12||z===top)aim=Math.max(.35,z);
}
const pad=()=>(11*aim+4)/R, inn=g=>ZONE[g][0]+pad()+(g===2?5/R:0), out=g=>ZONE[g][1]-pad()-(g?0:9/R), pace=g=>TAU/TURN[g], keep=(g,r)=>Math.max(inn(g),Math.min(out(g),r));
function depth(o){
 const f=o.f,s=phase(f),a=begun(f),k=f.due!=null?((s[1]==='hold'?s[0]:t)-a)/(f.due-a):1;o.in=Math.max(o.in||0,Math.min(1,k));return out(o.g)+(inn(o.g)-out(o.g))*o.in;
}
// with no ETA a plane keeps to the middle of its zone, or to one of a few lanes when the zone is too full for one circle
const lanes=[0,0,0], goal=o=>keep(o.g,(o.f.first!=null?depth(o):inn(o.g)+((o.lane||0)+.5)/(lanes[o.g]||1)*(out(o.g)-inn(o.g)))+(o.dr||0)/R);
// At the middle of the building ring a nominal jet takes 64 seconds per lap.
// Convert its share of that distance back to an angle at its actual radius.
// Waiting and checks retain their own fixed turns.
const motionRate=o=>o.f.speedReason==='waiting'?1:(airs.get(o.f.id)?.rate??meanRate);
function fly(A,dt){
 if(!dt||!A.length)return;
 const lo=inn(0),hi=out(0),step=dt*flow*pace(0),nominal=step*(lo+hi)/2,gap=26*size/R;
 const ease=Math.exp(-3*dt),steer=1-Math.exp(-dt/.17);
 for(const o of A){
  const target=motionRate(o),before=o.rate??target;
  o.rate=target+(before-target)*ease;
  o.travel=nominal*(before+o.rate)/2;
  o.dr*=Math.max(0,1-dt*.6);
 }
 const pairs=neighbors(A,gap,true);
 for(const o of A){
  const r=o.r,restore=(goal(o)-r)*1.5;
  // Only a real stage change starts a new heading. Traffic can move
  // the edge past a jet that is already banking.
  const s=o.steer??={lateral:0};
  s.bankWeight=1;
  if(r<lo||r>hi){
   s.lateral=0;
   o.r=r+restore*dt;
   // Start turning toward the tangent within .2s of the edge at the
   // current radial speed. Leave the transfer path and clearances intact.
   if(s.heading!==undefined&&!hover){
    const remaining=Math.max(0,lo-o.r,o.r-hi);
    s.bankWeight=Math.min(1,remaining/(.2*Math.abs(restore)));
   }
  }else{
   // A close pass can reverse the requested side on consecutive frames.
   // Ease lateral velocity, leaving the final clearance correction immediate.
   const limit=.38*o.travel/dt;
   const target=hover?0:Math.max(-limit,Math.min(limit,(restore+o.u*2.5)*flow));
   s.lateral+=(target-s.lateral)*steer;
   s.lateral=Math.max(-limit,Math.min(limit,s.lateral));
   o.r=keep(0,r+s.lateral*dt);
  }
  // A lane change uses part of the same distance. Keep moving forward
  // during takeoff or a change of stage, whose timing is independent.
  const arc=Math.sqrt(Math.max(.36*o.travel**2,o.travel**2-(o.r-r)**2));
  // The ring has already rotated by step. A jet may yield or move aside
  // within this frame's bounds, but it cannot reverse or cross rings.
  o.off-=step;
  o.minOff=o.off+.1*arc/o.r;o.maxOff=o.off+2.2*nominal/o.r;
  o.off+=arc/((o.r+r)/2);
  o.minR=Math.min(o.r,Math.max(lo,r-nominal*1.2));
  o.maxR=Math.max(o.r,Math.min(hi,r+nominal*1.2));
 }
 separate(pairs,gap,6);
 for(const o of A)o.off=wrap(o.off);
}
// Remap a pass within the usable part of the ring, excluding the fixed-size
// margins. A narrow screen can still compress a gap, even with flow at zero.
// Correct it before the next paint, without advancing the turn or speed.
function refitAir(A,[from,to],fresh){
 const lo=inn(0),hi=out(0),gap=24*size/R;
 if(from===lo&&to===hi||to<=from)return;
 for(const o of A){
  if(!fresh.has(o))o.r=keep(0,lo+(o.r-from)*(hi-lo)/(to-from));
  o.minR=lo;o.maxR=hi;
  o.minOff=o.off-gap/o.r;o.maxOff=o.off+gap/o.r;
 }
 separate(neighbors(A,gap,false),gap,16);
 for(const o of A){o.off=wrap(o.off);o.th=rot[0]+o.off}
}
function neighbors(A,gap,steer){
 // Walk forward from each jet only as far as its passing distance, including
 // across the angle seam. Reuse this short list for the clearance checks.
 const pairs=[],reach=Math.min(Math.PI,3*gap/inn(0));
 A.sort((a,b)=>a.off-b.off);
 for(let i=0;i<A.length;i++){
  const p=A[i];
  for(let j=i+1;j<i+A.length;j++){
   const q=A[j%A.length],angle=q.off-p.off+(j>=A.length?TAU:0);
   if(angle>=reach)break;
   pairs.push(p,q);
   const y=q.r-p.r;
   if(steer&&p.travel/p.r>q.travel/q.r&&Math.abs(y)<gap*1.4){
    // In the same lane, offer the quicker jet the inside of the bend.
    const space=Math.sign(y||1)*(gap*1.4-Math.abs(y));
    p.u-=space;q.u+=space;
   }
  }
 }
 return pairs;
}
function separate(pairs,gap,passes){
 // Two simultaneous passes can ask the same plane to move in opposite
 // directions. Resolve the actual gaps in turn, sharing the correction.
 // Bound both the work and the displacement, even when the fleet changes.
 for(let pass=0;pass<passes;pass++){
  let clear=true;
  for(let i=0;i<pairs.length;i+=2){
   const p=pairs[i],q=pairs[i+1],y=q.r-p.r;
   if(Math.abs(y)>=gap)continue;
   const x=wrap(q.off-p.off)*(p.r+q.r)/2;
   if(Math.abs(x)>=gap)continue;
   const d=Math.hypot(x,y);
   if(d>=gap)continue;
   clear=false;
   const push=(gap-d)/2,dx=d?x/d:1,dy=d?y/d:0;
   yieldSpace(p,-dx,-dy,push);
   yieldSpace(q,dx,dy,push);
  }
  if(clear)break;
 }
}
function yieldSpace(o,x,y,push){
 o.off=Math.max(o.minOff,Math.min(o.maxOff,o.off+x*push/o.r));
 o.r=Math.max(o.minR,Math.min(o.maxR,o.r+y*push));
}
function spread(dt,staticRing){
 const D=33*aim,now=staticRing!==undefined;
 for(let g=0;g<3;g++){
  if(now&&g!==staticRing)continue;
  const A=[];for(const k in pl){const o=pl[k];if(!o.gone&&!o.out&&o.g===g&&o.wait!==0&&o.th!==null){o.v=o.u=0;A.push(o)}}
  const w=dt*flow*pace(g);
  if(!now&&g===0){fly(A,dt);continue}
  const n=A.length;for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){const p=A[i],q=A[j],y=(p.r-q.r)*R;if(Math.abs(y)>=D)continue;const m=(p.r+q.r)/2*R;let x=wrap(p.off-q.off)*m;
    if(Math.abs(x)>=D)continue;const d=Math.hypot(x,y);if(d>=D)continue;if(Math.abs(x)<1)x=p.f.id<q.f.id?1:-1;
    const k=(D-d)/2;p.v+=Math.sign(x)*k;q.v-=Math.sign(x)*k;const e=y/Math.max(d,1)*k*.6;p.u+=e;q.u-=e}
  if(n>1){A.sort((a,b)=>a.off-b.off);A.forEach((o,i)=>{const a=A[(i+n-1)%n].off-(i?0:TAU),b=A[(i+1)%n].off+(i===n-1?TAU:0);o.v+=((a+b)/2-o.off)*o.r*R*(now?.1:.25*dt)})}
  for(const o of A){const m=o.v/(o.r*R);o.off=wrap(o.off+(now?m*.5:Math.max(-.7*w,Math.min(4*w,m*Math.min(1,dt*3)))));o.dr=((o.dr||0)+(now?o.u*.5:o.u*Math.min(1,dt*3)))*(now?.97:1-Math.min(1,dt*.6));if(now)o.r=goal(o)}}
}
const ringOf=s=>!up(s)?null:s[1]==='check'?2:s[1]==='line'||s[1]==='hold'?1:0;
const lit=f=>sel.k==='home'||sel.k==='fuel'||sel.k==='new'||(sel.k==='flight'&&sel.id===f.id)||(sel.k==='project'&&sel.id===f.p)||(sel.k==='clash'&&(group(sel.id)?.up.includes(f.id)??true));
function button(f){
 const b=document.createElement('button');b.type='button';b.className='pl';b.dataset.f=f.id;b.innerHTML='<span class="tag"></span>';
 b.onfocus=()=>{if(b.matches(':focus-visible')){hover=f.id;tags()}};b.onblur=()=>{if(hover===f.id){hover=null;tags()}};layer.append(b);return b;
}
// a trail for a plane that was already flying before we looked
const arc=o=>{o.h=[];for(let q=20;q>=0;q--){const z=o.th-q*4*size/(o.r*R);o.h.push([cx+Math.cos(z)*o.r*R,cy+Math.sin(z)*o.r*R])}};
const APPROACH=.5;
// Pick one arrival before the key can resize the scope. A flight first seen on the ground is history.
function touchdown(){
 let last,at=-Infinity;
 // Keep flight order on ties, like the landed list and the headline.
 for(const f of F){const o=pl[f.id];if(!o||o.out||o.gone||o.wait===0)continue;
  const s=phase(f);if(s[1]==='land'&&s[0]>at){last=f;at=s[0]}}
 if(last){pulse={k:0,c:last.c,id:last.id};down=last.cs}
}
const retire=o=>{if(hover===o.f.id)hover=null;o.b.remove();delete pl[o.f.id]};
// who is on the scope, and in which zone
function crew(jump,oldLane){
 if(!W)return;
 const ord=Object.keys(P),nu=new Set();
 for(const k in pl){const o=pl[k];if(!by[k]){if(jump||o.wait===0)retire(o);else o.out=1}else o.f=by[k]}
 F.forEach(f=>{const s=phase(f),o=pl[f.id],g=ringOf(s);
  if(g===null){
   if(!o)return;
   // Only a plane already in checks can make the short final approach. It has no ring or button.
   if(s?.[1]==='land'&&pulse.id===f.id&&pulse.k<APPROACH&&(o.g===2||o.wait===0)){
    if(o.wait!==0){o.wait=0;o.g=null;o.from=o.r;o.la=0;o.h.length=0;o.b.style.display='none';if(hover===f.id)hover=null}
   }else if(jump||s?.[1]==='land'||o.wait===0)retire(o);else o.out=1;
   return
  }
  if(!o||o.gone||o.wait===0){const n=pl[f.id]={f,b:o?o.b:button(f),th:null,r:s[1]==='air'&&t-s[0]<4&&!jump&&!calm.matches?1.05:null,g,a:0,h:[],off:0,dr:0,wait:null};n.b.style.display='';nu.add(n)}
  else{o.out=0;if(o.g!==g){o.g=g;o.rate=1;o.steer=null;if(o.th!==null)o.off=wrap(o.th-rot[g])}}});
 const here=[0,1,2].map(g=>Object.values(pl).filter(o=>!o.out&&!o.gone&&o.g===g));
 // A resize, tab return or full snapshot can include planes already in flight.
 // In reduced motion a new flight or a stage change needs a static layout,
 // but resizing or selecting an existing plane must preserve its position.
 const arrange=calm.matches?here.some(all=>all.some(o=>o.lg!==o.g)):jump&&here.every(all=>all.every(o=>nu.has(o)));
 if(calm.matches&&!oldLane)oldLane=[inn(0),out(0)];
 fit(here.map(a=>a.length),jump);if(jump||calm.matches)size=aim;
 here.forEach((all,g)=>{const n=Math.max(1,Math.ceil(all.length*36*aim/(TAU*(inn(g)+out(g))/2*R)));
  // Departures can collapse a waiting or checks lane without changing any
  // survivor's stage. Only that ring needs new positions while motion is off.
  const relane=calm.matches&&g>0&&all.length>1&&n!==lanes[g];
  if(n!==lanes[g]){lanes[g]=n;[...all].sort((a,b)=>(a.off+TAU)%TAU-(b.off+TAU)%TAU).forEach((o,i)=>o.lane=i%n)}else all.filter(o=>nu.has(o)||o.lane===undefined||o.lg!==g).forEach(o=>{const c=Array(n).fill(0);all.forEach(x=>{if(x!==o&&x.lg===g)c[x.lane]++});o.lane=c.indexOf(Math.min(...c))});all.forEach(o=>o.lg=g);
  const set=o=>{if(o.r===null||jump&&o.r>1)o.r=goal(o);o.th=rot[g]+o.off;if(o.r<1)arc(o)};
  if(arrange||relane){
   all.sort((a,b)=>ord.indexOf(a.f.p)-ord.indexOf(b.f.p)).forEach((o,i)=>{
    o.off=wrap(i*TAU/all.length);o.lane=i%n;o.th=0;
    // Break ties for coincident ETAs so the initial spacing pass can
    // separate neighbors radially before the first frame.
    o.dr=g===0&&o.f.first!=null?o.lane-(n-1)/2:0;
    o.r=goal(o);
   });
   if(all.length>1)for(let i=0;i<160;i++)spread(1,g);
   all.forEach(o=>{o.th=rot[g]+o.off;arc(o)});
   return
  }
  all.filter(o=>nu.has(o)).forEach(o=>{const z=all.filter(x=>x.th!==null).map(x=>(x.off+TAU)%TAU).sort((x,y)=>x-y);let best=-1,at=0;z.forEach((x,i)=>{const nx=i+1<z.length?z[i+1]:z[0]+TAU;if(nx-x>best){best=nx-x;at=(x+nx)/2}});o.off=wrap(at);set(o);if(o.r>1)lights.push({k:0,th:o.th,c:P[o.f.p].c})})});
 if(!arrange&&oldLane)refitAir(here[0],oldLane,nu);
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
function pointPlane(o,dt,turnWeight,maxTurn){
 const r=o.pr,th=o.pt;
 // Data-only repaints have no new direction. Rebase the next velocity
 // sample in case the scope was resized, without straightening a bank.
 o.pr=o.r;o.pt=o.th;
 if(!dt&&o.ang!==undefined&&!calm.matches)return;
 const vr=dt&&r!==undefined&&!calm.matches?(o.r-r)*R/dt:0;
 const vt=dt&&th!==undefined?wrap(o.th-th)*o.r*R/dt:0;
 // As the fleet slows to a hover stop, ignore tiny sideways corrections.
 const floor=o.g===0&&!hover?1e-5:.5*pace(o.g)*o.r*R;
 const s=o.steer;
 const bank=Math.abs(vr*dt)<40?Math.atan2(vr,Math.max(vt,floor)):0;
 o.ang=o.th+Math.PI/2-bank*(s?.bankWeight??1);
 if(!s)return;
 // A new ring starts on the actual course. Subsequent turns take the
 // shorter arc across the angle seam, bounded in radians per second.
 if(!hover&&s.heading!==undefined){
  const turn=wrap(o.ang-s.heading)*turnWeight;
  o.ang=s.heading+Math.max(-maxTurn,Math.min(maxTurn,turn));
 }
 s.heading=o.ang;
}
function move(dt){
 if(!W)return;
 const want=hover&&pl[hover]&&!pl[hover].gone?0:1;flow+=(want-flow)*Math.min(1,dt*5);size+=(aim-size)*Math.min(1,dt*2);beat++;
 if(!calm.matches){for(let g=0;g<3;g++)rot[g]=wrap(rot[g]+dt*flow*pace(g));spread(dt)}
 const g=cx2;g.clearRect(0,0,W,H);
 if(!calm.matches){sweep=wrap(sweep+dt*TAU/12);beam.firstChild.style.transform=`rotate(${(sweep+Math.PI/2).toFixed(4)}rad)`}
 for(let i=lights.length;i--;){const l=lights[i];l.k+=dt/1.8;if(l.k>=1||calm.matches){lights.splice(i,1);continue}const q=.05+.3*(1-(1-l.k)**3);g.globalAlpha=(1-l.k)**1.5;g.strokeStyle=l.c;g.lineWidth=3.5;g.beginPath();g.arc(cx,cy,R-1,l.th-q,l.th+q);g.stroke()}g.globalAlpha=1;
 const turnWeight=1-Math.exp(-dt/.085),maxTurn=dt*150*Math.PI/180;
 const L=[];pulse.k+=dt;
 for(const k in pl){const o=pl[k];if(o.gone)continue;const f=o.f,s=phase(f);
  if(o.out||!s){o.a-=dt*(calm.matches?99:3.5);if(o.a<=0){o.gone=1;o.b.style.display='none';o.h.length=0;if(hover===k)hover=null;if(!by[k]){o.b.remove();delete pl[k]}continue}}else o.a=calm.matches?1:Math.min(1,o.a+dt*2.4);
  if(o.wait===0){
   if(pulse.k>=APPROACH){retire(o);continue}
   o.r=o.from+(CORE-o.from)*pulse.k/APPROACH;o.ang=o.th+Math.PI;
  }else{
   o.th=rot[o.g]+o.off;
   if(calm.matches){if(o.g!==0||o.r>1||o.r<ZONE[0][0])o.r=goal(o)}
   else if(o.g!==0||o.out)o.r+=(goal(o)-o.r)*Math.min(1,dt*1.5);
  }
  const x=cx+Math.cos(o.th)*o.r*R,y=cy+Math.sin(o.th)*o.r*R,l=o.h.at(-1);
  if(o.out||calm.matches)o.steer=null;
  if(o.wait!==0)pointPlane(o,dt,turnWeight,maxTurn);
  if(!l||Math.hypot(x-l[0],y-l[1])>3.2)o.h.push([x,y]);
  o.x=x;o.y=y;let d=0,i=o.h.length-1;const long=(o.wait===0?150:92)*size;for(;i>0;i--){d+=Math.hypot(o.h[i][0]-o.h[i-1][0],o.h[i][1]-o.h[i-1][1]);if(d>long)break}if(i>0)o.h.splice(0,i);
  if(calm.matches)arc(o);
  L.push(o)}
 // what's in whose way, drawn only when you ask: between the planes, or to the center for a change that already landed
 {const G=sel.k==='clash'?group(sel.id):sel.k==='flight'?groupOf(sel.id):groupOf(hover);if(G){const at=i=>{const o=pl[i];return o&&!o.gone&&!o.out?[o.x,o.y]:[cx,cy]};g.strokeStyle=COL.care;g.lineWidth=1.5;g.setLineDash([3,5]);for(const c of G.l){const a=at(c.a),b=at(c.b);g.beginPath();g.moveTo(...a);g.lineTo(...b);g.stroke()}g.setLineDash([])}}
 // center
 const n=F.filter(f=>(phase(f)||[])[1]==='land').length;
 // The count includes every arrival immediately. Only the latest one lights up the center.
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
// ---- instruments: optional estimates. Zero is a known value; a missing or invalid one reads as not known.
const intv=n=>Number.isInteger(n)&&n>=0, fmt=n=>n.toLocaleString('en-US');
const lines=f=>intv(f.linesChanged);
const SEE={tests:'running tests',tool:'running a tool',waiting:'waiting',idle:'idle'};
// A timestamp belongs to a measurement, never to the enclosing snapshot or
// heartbeat. Old reporters still carry an integer and sometimes a basis.
const SAMPLE={
 stream:'Measured from the output stream.',visible:'Timed visible output.',decode:'Timed from first to last token.',
 reply:'Estimated over the last reply.',recent:'Estimated from recent replies.',turn:'Estimated over the whole turn.'
};
const BASIS={decode:'Measured from the output stream.',reply:SAMPLE.reply,api:'Reported API time.',recent:SAMPLE.recent};
const airs=new Map(),multiply=tps=>Math.max(.55,Math.min(1.8,Math.sqrt(tps/40)));
let meanRate=1,airDue=0;
function reading(f,m,now){
 const s=phase(f),speed=f.airspeed,q=f.airspeedSample;
 if(f.stale||up(s)&&m&&(m.quiet||!m.heard||now-m.heard>45000))return {value:'No reading',note:'Quiet, may be out of date.'};
 if(m?.ok===false)return;
 if(m&&up(s))airDue=Math.min(airDue,m.heard+45001);
 const reason=speed===0&&typeof f.speedReason==='string'&&Object.hasOwn(SEE,f.speedReason)?SEE[f.speedReason]:'';
 const zero=speed===0?{value:'0 tok/s'+(reason?' ('+reason+')':''),tag:'0 tok/s',board:reason||'0 tok/s'}:null;
 if(s[1]!=='air'||reason==='waiting')return zero;
 const timed=Number.isInteger(q?.at)&&typeof q.basis==='string'&&Object.hasOwn(SAMPLE,q.basis)&&
  Number.isFinite(q.tps)&&q.tps>0&&q.tps<=3000;
 if(timed){
  const age=now-q.at;
  // Don't resurrect the same expired measurement through its legacy mirror.
  const stream=q.basis==='stream',ttl=stream?15000:120000;
  if(age<0||age>ttl)return zero;
  const live=stream&&linked&&speed!==0;
  airDue=Math.min(airDue,q.at+ttl+1,live?Infinity:(Math.floor(now/1000)+1)*1000);
  const estimate=['reply','recent','turn'].includes(q.basis);
  const value=(estimate?'≈':'')+(q.tps<.01?'<0.01':fmt(q.tps))+' tok/s · '+(live?'Live':Math.floor(age/1000)+'s ago');
  const note=SAMPLE[q.basis],status=reason&&reason[0].toUpperCase()+reason.slice(1);
  const tag=(reason?({tool:'Tool',tests:'Tests',idle:'Idle'}[f.speedReason]+' · '):'')+value;
  return {rate:multiply(q.tps),tag,board:status?status+' · '+value:tag,
   value:status||value,note:status?'Last reading '+value+'. '+note:note};
 }
 if(!intv(speed)||speed>100000||!speed)return zero;
 const basis=typeof f.speedBasis==='string'&&Object.hasOwn(BASIS,f.speedBasis)?f.speedBasis:'recent';
 const value=(basis==='recent'||basis==='reply'?'≈':'')+fmt(speed)+' tok/s';
 return {rate:multiply(speed),tag:value+' · age N/A',board:value+' · age unknown',value,note:BASIS[basis]+' Age unknown.'};
}
// Share one pass across motion, the scope and the Board. Only the animation
// can use the fleet average. Recheck age on the existing frame clock.
function readAirspeeds(now){
 const machines=new Map(side.machines.map(m=>[m.name,m]));
 let sum=0,count=0;
 airDue=Infinity;
 airs.clear();
 for(const f of F){
  const a=reading(f,machines.get(f.on),now);
  if(!a)continue;
  airs.set(f.id,a);
  if(a.rate){sum+=a.rate;count++}
 }
 meanRate=count?sum/count:1;
}
function paintAirspeeds(){
 if(sel.k==='flight'){
  const el=$('#panel .ai'),a=airs.get(sel.id);
  if(el){
   el.classList.toggle('unk',!a);
   fill(el,esc(a?.value||'Not known')+(a?.note?'<small>'+esc(a.note)+'</small>':''));
  }
 }
 if(view==='board')for(const f of F){
  const el=rowEls[f.id]?.speed,value=airs.get(f.id)?.board||'';
  if(el&&el.textContent!==value)el.textContent=value;
 }
}
function elevation(f){
 const n=f.linesChanged,text=lines(f)?`${fmt(n*10)} ft`:'';
 return `<dt>Elevation</dt><dd class="el${text?'':f.stale?'':' unk'}">${f.stale?'No reading':text||'Not known'}<small>${f.stale?'Quiet, may be out of date.':lines(f)?`${fmt(n)} line${n===1?'':'s'} changed at 10 feet per line.`:''}</small></dd>`;
}
// each plane's label, like on a real radar: its callsign, the time it has left, and a thin line to the plane. They show while there's room for them all.
// One that would cover another plane, a label or the words around the scope tries its other corners, then waits until one is clear.
const leftOf=(f,s)=>f.stale?'Quiet':s[1]==='air'&&t-begun(f)<1?'Took off':f.due==null?'':t>f.due-1?'Due now':span(f.due-t);
function names(g,L,dt){
 const Z=zoom(),small=R<220,few=L.length<=(small?7:R<420?16:24),fs=(small?11.5:13)*Z,lh=fs*1.24,box=[...pills],hit=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
 const wide=innerWidth>1120;
 if(!walls||beat%40===0){const c=cv.getBoundingClientRect();walls=corn?[...document.querySelectorAll('#say span,#sub,#machines li')].map(e=>e.getBoundingClientRect()).filter(b=>b.width).map(b=>[b.left-c.left-4,b.top-c.top-2,b.right-c.left+8,b.bottom-c.top+2]):[]}box.push(...walls);
 for(const o of L){const z=(o.tx?18:10)*size+3;box.push([o.x-z,o.y-z,o.x+z,o.y+z,o]);if(o.tx&&o.box)box.push([...o.box,o])}
 g.textBaseline='middle';g.lineJoin='round';
 for(const o of L){const f=o.f,s=phase(f)||[0,''],sub=leftOf(f,s),k=f.cs+sub+fs;let to=0;
  if(o.lw?.[0]!==k){g.font=face2(600,fs);const a=g.measureText(f.cs).width;g.font=face2(500,fs*.94);o.lw=[k,Math.max(a,sub?g.measureText(sub).width:0)]}
  const w0=o.lw[1],ready=!f.stale&&!late(f,s)&&!groupOf(f.id),plain=ready&&/^[A-Z]{2} \d/.test(f.cs||'')&&!!f.on&&up(s);
  // Desktop radar labels only, while there is room for them, and never on an alert, a quiet plane or the selected flight's info card.
  const reading=wide&&few&&plain?airs.get(f.id)?.tag||'':'';
  const ik=wide&&few&&plain?reading+'|'+(f.linesChanged??''):'';
  if(o.ik!==ik){o.ik=ik;o.it=ik?[reading,lines(f)?fmt(f.linesChanged*10)+' ft':''].filter(Boolean).join(' · '):''}
  const mk=o.it+'|'+fs;if(o.mk!==mk){o.mk=mk;g.font=face2(500,fs*.82);o.iw=o.it?g.measureText(o.it).width:0}
  // A third line sits under the callsign and, when there is one, the ETA. Its box is the size of what is drawn, and no bigger.
  const note=!!o.it,base=(sub?2:1)*lh,full=note?base+lh:base,W1=note?Math.max(w0,o.iw):w0;
  if(few&&!o.tx&&o.wait!==0&&!o.out&&!(sel.k==='flight'&&sel.id===f.id)){
   const X=o.x>=cx?1:-1,Y=o.y>=cy?1:-1,far=11*size+(small?5:10)*Z;
   const geo=(d,w,h)=>{const x=o.x+d[0]*far,y=o.y+d[1]*(far*.72+h/2);return [d[0]>0?x:x-w-7,y-h/2,d[0]>0?x+w+7:x,y+h/2,x,y,d]};
   const fitsBox=b=>b[0]>1&&b[2]<W-1&&b[1]>1&&b[3]<H&&!(Math.hypot(Math.max(b[0]-cx,cx-b[2],0),Math.max(b[1]-cy,cy-b[3],0))<R*CORE+3)&&!box.some(q=>q[4]!==o&&hit(b,q))&&!o.h.some((p,i)=>i%3===0&&p[0]>b[0]&&p[0]<b[2]&&p[1]>b[1]&&p[1]<b[3]);
   // Try the full label first (callsign, ETA and instruments), keeping its current spot while it still fits. If no spot will hold the taller
   // label, fall back to the shorter callsign and ETA so the label stays up, just without the instruments line.
   const order=o.sd?[o.sd].concat([[X,Y],[X,-Y],[-X,Y],[-X,-Y]]):[[X,Y],[X,-Y],[-X,Y],[-X,-Y]];
   let side=order.find(d=>fitsBox(geo(d,W1,full))),short=false;
   if(!side){short=true;side=order.find(d=>fitsBox(geo(d,w0,base)))}
   const was=side&&o.sd&&side[0]===o.sd[0]&&side[1]===o.sd[1];
   if(side&&(was||!(o.la>.05))){o.sd=side;o.lbn=note&&!short;to=1}
   if(o.sd){const b=geo(o.sd,o.lbn?W1:w0,o.lbn?full:base);o.lb=b;if(to)box.push([b[0]-2,b[1]-1,b[2]+2,b[3]+1,f])}
  }
  o.la=calm.matches?to:Math.max(0,Math.min(1,(o.la||0)+(to?dt*4:-dt*6)));
  if(o.la>0&&o.lb&&!o.tx){const b=o.lb,[dx,dy]=b[6],x=b[4]+dx*7,top=b[1]+lh/2+.5,a=o.la*o.a*(lit(f)?1:.25)*(f.stale?.5:1),e=Math.hypot(b[4]-o.x,b[5]-o.y)||1,n=12*size;
   g.globalAlpha=a*(.5+.5*(o.gl||0));g.strokeStyle='#7f8b99';g.lineWidth=Z;g.beginPath();if(e>n){g.moveTo(o.x+(b[4]-o.x)/e*n,o.y+(b[5]-o.y)/e*n);g.lineTo(b[4],b[5])}g.moveTo(b[4],b[1]+2);g.lineTo(b[4],b[1]+(o.lbn?full:base)-2);g.stroke();
   g.textAlign=dx>0?'left':'right';g.globalAlpha=a;g.strokeStyle='#0c1014';g.lineWidth=3.5;g.font=face2(600,fs);g.strokeText(f.cs,x,top);g.fillStyle='#e6eaf0';g.fillText(f.cs,x,top);
   if(sub){g.font=face2(500,fs*.94);g.strokeText(sub,x,top+lh);g.fillStyle='#a9b3bf';g.fillText(sub,x,top+lh)}
   if(o.lbn&&note){g.font=face2(500,fs*.82);const at=top+(sub?2:1)*lh;g.strokeText(o.it,x,at);g.fillStyle='#a9b3bf';g.fillText(o.it,x,at)}g.globalAlpha=1}}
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
 const fresh=a?null:ended('land')[0],fly=F.filter(f=>up(phase(f))),lt=fly.filter(f=>late(f)).length,due=Math.max(...fly.map(f=>f.due??1e9)),tail=lt?` ${lt} running late.`:a&&due<1e9?due<=t?' The last one is due any minute.':` The last ETA is ${when(due).replace(' ','\u00a0')}.`:'';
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
  c=document.createElement('div');c.className='ask';c.can=k.can&&may;const qs=c.can?k.qs:[{text:s[2]}];cards.set(id,c);
  c.innerHTML=`<div class="top"><p class="from"></p><h3>${esc(f.n)}</h3></div>${qs.map((x,i)=>c.can?`<fieldset data-i="${i}"><legend>${esc(x.text)}</legend>${x.options.map((o,j)=>`<label class="pickone"><input type="${x.multi?'checkbox':'radio'}" name="${esc(id)}-${i}" value="${j}"><span><b>${esc(o.label)}</b>${o.about?`<small>${esc(o.about)}</small>`:''}</span></label>`).join('')}${x.free?`<textarea rows="${x.options.length?1:3}" maxlength="4000" aria-label="Your own answer" placeholder="${x.options.length?'Or say it your way':'Your answer'}"></textarea>`:''}</fieldset>`:`<p class="q">${esc(x.text)}</p>`).join('')}<p class="note" role="status"></p><div class="acts"></div>`;
  const read=()=>[...c.querySelectorAll('fieldset')].map((b,i)=>{const pick=[...b.querySelectorAll('input:checked')].map(x=>+x.value),say=b.querySelector('textarea')?.value.trim()||'';return pick.length?{pick,as:pick.map(j=>qs[i].options[j].label).join(', ')}:say?{say,as:say}:null});
  // choosing one of its answers and writing your own are either-or
  c.oninput=e=>{const b=e.target.closest('fieldset');if(e.target.matches('textarea')){e.target.style.height='auto';e.target.style.height=e.target.scrollHeight+2+'px';if(e.target.value.trim())b.querySelectorAll('input:checked').forEach(x=>{x.checked=false})}else{const w=b.querySelector('textarea');if(w)w.value=''}c.error='';paint(c)};
  c.read=read;c.send=async()=>{const a=read();if(c.busy||a.some(x=>!x))return;c.busy=true;c.error='';c.said=a.map(x=>x.as).join('. ');paint(c);
   try{const r=await fetch('answer',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({flight:c.f.id,ask:id,answers:a.map(({pick,say})=>pick?{pick}:{say})})}),j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'The tower didn’t take it. Try again.');c.out=true}
   catch(e){c.busy=false;c.error=e instanceof TypeError?'The tower didn’t answer. Try again.':e.message}paint(c)};
 }
 c.querySelector('.from').textContent=f.cs+', '+nm(f.p)+', waiting since '+when(s[0]);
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
const ended=k=>F.filter(f=>phase(f)[1]===k&&isToday(phase(f)[0])).sort((a,b)=>phase(b)[0]-phase(a)[0]);
const gone=f=>`<div>${back}<h2 class="big" tabindex="-1">${esc(f)}</h2><p class="why">It’s no longer on the board.</p></div>`;
// ---- the terminal: a gate for each of GitHub's runners, the jobs waiting for one, and the last 24 hours
let CREW=null;const brief=ms=>ms===null?'':ms<1000?'none':ms<6e4?Math.round(ms/1000)+' s':span(ms/6e4), about=ms=>brief(ms<6e4?ms:Math.round(ms/6e4)*6e4), many=(n,s)=>n+' '+s+(n===1?'':'s');
const gdot=j=>`<i class="dot" style="background:${j.c||'#6d7784'}"></i>`, away=()=>CREW?.away||[], held=()=>CREW?[...CREW.crews.flatMap(g=>g.stands).filter(s=>s.state==='work'),...away()]:[];
const conditions=()=>CREW?.weather||[], activeWeather=()=>conditions().filter(x=>x.active);
const expiring=()=>CREW?.key==='ok'&&CREW.ends&&CREW.ends-Date.now()<14*864e5;
// The line is already counted in care. When several runs share it, show its evidence in Weather instead.
const worries=()=>CREW?CREW.care.length+(CREW.key==='bad')+(expiring()?1:0)+activeWeather().filter(x=>x.kind!=='queue').length:0;
const weatherGate=r=>r.stand?`<button type="button" data-wgate="${esc(r.stand)}">Gate ${esc(r.gate)}</button>`:esc(r.gate);
const weatherRun=r=>{
 const label='Run '+r.run,pass=r.pass,change=[r.repo,r.name,r.branch,r.sha,r.pr?'PR '+r.pr:''].filter(Boolean).join(' · ');
 return `<li>${r.u?link(r.u,label):esc(label)}${r.gate?' · '+weatherGate(r):''} · ${on(at(r.at))}${r.how==='timed_out'?' · Timed out':''}${change?`<span>${esc(change)}</span>`:''}${pass?`<span class="passed">${link(pass.u,pass.run===r.run?'Rerun passed':pass.newer?'Newer commit passed':'Run '+pass.run+' passed')} at ${on(at(pass.at))}</span>`:''}</li>`;
};
function condition(x){
 const provider=x.kind==='provider',queue=x.kind==='queue',l=x.flights.map(i=>by[i]).filter(Boolean);
 const title=provider?link(x.u,x.title):esc(x.title),state=x.stale?x.provider+' · last report':provider?x.provider+' · '+(x.summary?'service status':x.status):queue?'Shared queue':x.active?'Repeated failures':x.remaining?'One without a later pass':'Passing again';
 const attempts=x.attempts>x.n?`${many(x.attempts,'failed attempt')}${x.reruns?', including '+many(x.reruns,'rerun'):''}. `:'';
 const capacity=x.count===1?x.busy?' The gate is busy.':'':x.count?` ${x.busy} of ${x.count} gates in use.`:'';
 const text=provider?`${x.summary?'Status page updated':'Updated'} ${on(at(x.updated))}.`:queue?`${many(x.n,'run')}. The first job has waited ${span(t-at(x.since))}.${capacity}`:`${esc(x.repo)} · ${esc(x.flow)} · since ${on(at(x.since))}. ${attempts}${x.remaining<x.n?`${x.n-x.remaining} of ${x.n} cleared.`:''}`;
 const planes=l.length||x.moreFlights?`<p class="wx-planes">${l.map(f=>`<button type="button" data-f="${esc(f.id)}" aria-label="${esc(f.cs)}, ${esc(f.n)}">${esc(f.cs)}</button>`).join('')}${x.moreFlights?'<span>More flights affected</span>':''}</p>`:'';
 const evidence=provider?'':`<details><summary>${queue?'Waiting runs':'Compare runs'}${x.n>x.runs.length?` (${x.runs.length} of ${x.n})`:''}</summary>${queue?x.gates.length?`<p>Busy now${x.busy>x.gates.length?` (${x.gates.length} of ${x.busy})`:''} · ${x.gates.map(weatherGate).join(', ')}</p>`:'':'<p>Failures in the last 30 minutes may have different causes.</p>'}<ul>${x.runs.map(weatherRun).join('')}</ul></details>`;
 return `<article data-weather="${esc(x.id)}" class="wx${x.active?' active':''}"><p class="wx-state">${esc(state)}</p><h3>${title}</h3><p>${text}</p>${planes}${evidence}</article>`;
}
function weatherView(){
 const l=conditions(),n=activeWeather().length,providers=CREW?.providers||[];
 if(!l.length&&!providers.length)return '';
 const status=providers.map(p=>p.ok===null?'Checking '+p.name:p.ok?p.name+' checked '+on(at(p.at)):p.name+' status unavailable'+(p.at?', last read '+on(at(p.at)):''));
 return `<div id="c-weather"><h2>Weather${n?` <span>${n}</span>`:''}</h2><p class="hint">Tracks repeated check failures, long queues and service issues.</p>${l.slice(0,3).map(condition).join('')}${l.length>3?`<details class="wx-more"><summary>${l.length-3} more</summary>${l.slice(3).map(condition).join('')}</details>`:''}${l.some(x=>x.moreReports)?'<p class="wx-feeds">Only some reports are shown.</p>':''}${status.length?`<p class="wx-feeds">${esc(status.join(' · '))}</p>`:''}</div>`;
}
const weatherHint=id=>{
 if(!id||!up(phase(by[id])))return '';
 const l=activeWeather().filter(x=>x.flights.includes(id));
 if(!l.length)return '';
 const first=l[0],more=l.length>1?` and ${l.length-1} more`:'';
 return `<div class="wx-hint"><h2>Weather</h2><p class="hint">Repeated check failures or long queues.</p><a href="#terminal" data-wshow="${esc(first.id)}">${esc(short(first.title,100))}${more}</a></div>`;
};
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-wgate],[data-wshow]');if(!b||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
 const id=b.dataset.wshow;
 if(id){e.preventDefault();location.hash='terminal';show('terminal')}
 const el=$(id?`[data-weather="${CSS.escape(id)}"]`:`.st[data-stand="${CSS.escape(b.dataset.wgate)}"]`);
 if(!el)return;
 if(id){const more=el.closest('.wx-more'),details=el.querySelector('details');if(more)more.open=true;if(details)details.open=true}
 el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'center'});
});
// a gate works a flight while it's still in the air: its jobs at gates, and its jobs waiting for one
const serving=id=>[...held().filter(s=>s.job?.f===id).map(s=>[s.job,'at '+(s.gate?'gate '+s.gate:s.id.startsWith('job-')?'a remote gate':s.id)]),...(CREW?.line||[]).filter(j=>j.f===id).map(j=>[j,'waiting for a gate'])];
const HOSTED='github actions', hall=g=>g.letter?'Concourse '+g.letter:g.id===HOSTED?'Remote gates':'Gates', hallName=g=>g.id===HOSTED?'GitHub’s machines':g.id?g.name:'', gateOf=s=>s.gate?'gate '+s.gate:s.id;
const titled=g=>`${esc(hall(g))}${hallName(g)?`<em>${esc(hallName(g))}</em>`:''}`, ENDS={ok:['CLEARED','cleared','ok'],bad:['FAILED','failed','bad'],stop:['STOPPED','stopped','dim']}, flightOf=j=>j.cs||(j.pr?'PR '+j.pr:'');
// what the sign says, and its color. It only ever holds a flight or how the gate is, because longer words are hard to read on tiles
const posted=s=>s.job?[flightOf(s.job)||'WORKING','']:s.last?[ENDS[s.last.how][0],ENDS[s.last.how][2]]:s.state==='work'?['WORKING','dim']:s.state==='gone'?['MISSING','care']:s.state==='held'?['HELD','dim']:s.state==='ready'?['TURNING','dim']:s.state==='idle'?['UNKNOWN','dim']:['OPEN','dim'];
function gate(s){
 const j=s.job||s.last,run=s.job,go=run&&run.started?Math.max(0,t-at(run.started)):0,use=run?.usual/6e4,word=posted(s)[0],slot='<span class="post"></span>',say=word[0]+word.slice(1).toLowerCase(),cls=run?'work':s.last?'work '+s.last.how:s.state;
 const sign=run?.cs?`<button type="button" class="cs" data-f="${esc(run.f)}" aria-label="${esc(run.cs)}, ${esc(run.t)}">${slot}</button>`:`<span class="vh">${esc(run&&flightOf(run)||say)}</span>${slot}`;
 const what=j?`<p class="jb">${j.u?link(j.u,j.n):esc(j.n)}</p><p class="calm">${gdot(j)}${esc(nm(j.repo))}${flightOf(j)?run?'':', '+esc(flightOf(j)):j.branch?', '+esc(j.branch):''}</p>`:`<p class="jb">${s.state==='work'?'Finding out on what.':s.state==='gone'?`Last seen ${on(at(s.since))}`:s.state==='held'?`Held back by its own computer. Last seen ${on(at(s.since))}`:s.state==='idle'?`Not on a job. Last seen ${on(at(s.since))}`:s.state==='ready'?'Getting ready for its next job.':'Ready for a job.'}</p>`;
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
 const c=CREW,S=c?c.crews.flatMap(g=>g.stands):[],n=k=>S.filter(s=>s.state===k).length,w=n('work'),gone=n('gone'),back=n('held'),L=c?.line||[],A=away();
 const all=S.length,open=n('free'),known=c?.key==='ok';
 $('#c-say').innerHTML=!ready?'<span>Reaching the tower.</span>':!c?.ready&&!all&&!A.length?`<span>${c&&!c.ok?'GitHub isn’t answering.':c?'Asking GitHub.':'No gates to show.'}</span>`:`<span>${!all?'No gates of your own':known&&open===all&&all>1?`All ${all} gates are open`:known?`${w} of ${all}\u00a0gates in\u00a0use`+(gone?`, ${gone}\u00a0missing`:'')+(back?`, ${back}\u00a0held`:''):w?many(w,'gate')+' in\u00a0use':'No gate in\u00a0use'}.</span> ${A.length?`<span>${many(A.length,'job')} at ${A.length>1?'remote gates':'a remote gate'}.</span> `:''}<span>${L.length?many(L.length,'job')+' waiting.':'Nothing is waiting.'}</span>`;
 $('#c-pa').textContent=c&&linked&&c.ok?called([...S,...A]):'';
 $('#c-sub').textContent=!ready||!c?'':!linked?'The tower stopped answering. Trying again.':!c.ok?`GitHub isn’t answering${c.heard?', so this is from '+on(at(c.heard)):''}.`:c.low?'GitHub’s hourly limit is nearly used up, so this is on hold until it resets.':c.key==='none'?'Only gates seen with a job are shown. With a key, CTC can show the open and missing ones too. The README says how.':c.filling?'Still reading the last day.':'';
 $('#v-terminal').classList.toggle('lost',ready&&(!linked||!!c&&!c.ok));
 fill($('#c-bays'),c?c.crews.map(g=>`<section class="bays"><h2><span class="hall">${titled(g)}</span><span>${g.stands.filter(s=>s.state==='work').length} of ${g.stands.length} in use</span></h2><ul>${g.stands.map(gate).join('')}</ul></section>`).join('')+(A.length?`<section class="bays" id="c-away"><h2><span class="hall">${titled({id:HOSTED})}</span><span>${A.length} in use</span></h2><ul>${A.map(gate).join('')}</ul></section>`:''):'');post([...S,...A]);
 fill($('#c-day'),c?.stats.length?`<h2>The last 24 hours${c.stats.some(s=>s.hours?.some(h=>h.wait))?' <span><i class="mk"></i>a job waited over a minute</span>':''}</h2><ul class="days">${c.stats.map(tallyOf).join('')}</ul>`:'');
 const wx=weatherView(),active=activeWeather(),care=c?.care.filter(q=>q.k!=='line'||!active.some(x=>x.kind==='queue'&&x.group===q.group)),k=worries()-active.length;
 const more=$('.wx-more')?.open,expanded=[...document.querySelectorAll('.wx details[open]')].map(d=>d.closest('[data-weather]').dataset.weather);
 $('#c-side').classList.toggle('quiet',!wx&&!k&&!L.length&&!c?.early?.length);fill($('#c-side'),c?`${wx}<div><h2>Needs attention${k?` <span>${k}</span>`:''}</h2>${k?(c.key==='bad'?'<div class="it c"><b>GitHub turned the runner key down</b><span>Open and missing gates can’t be shown until there’s a new one.</span></div>':expiring()?`<div class="it c"><b>The runner key runs out ${new Date(c.ends).toLocaleDateString([],{timeZone,month:'long',day:'numeric'})}</b><span>After that, open and missing gates can’t be shown.</span></div>`:'')+care.slice(0,8).map(worry).join('')+(care.length>8?`<p class="calm">And ${care.length-8} more.</p>`:''):`<p class="calm">${active.length?'Nothing else':'Nothing'} right now.</p>`}</div><div><h2>Waiting for a gate${L.length?` <span>${L.length}</span>`:''}</h2>${L.length?L.slice(0,10).map(queued).join('')+(L.length>10?`<p class="calm">And ${L.length-10} more.</p>`:''):'<p class="calm">Every job has a gate.</p>'}</div>${c.early?.length?`<div id="c-early"><h2>Runs with no jobs yet <span>${c.early.length}</span></h2>${c.early.slice(0,5).map(early).join('')}${c.early.length>5?`<p class="calm">And ${c.early.length-5} more.</p>`:''}</div>`:''}`:'');
 if(more&&$('.wx-more'))$('.wx-more').open=true;
 for(const id of expanded){const d=$(`[data-weather="${CSS.escape(id)}"] details`);if(d)d.open=true}
}
function badge(){const n=worries(),b=$('#n-care');b.hidden=!n;b.textContent=n;$('#n-terminal').hidden=ready&&!CREW;$('#n-terminal').setAttribute('aria-label','Terminal'+(n?`, ${n} ${n>1?'need':'needs'} attention`:''))}
// Keep each GitHub observation beside its own link, even across projects.
function pulls(f){
 const l=f.links||[],by=new Map(),rows=new Map((f.clearance||[]).map(x=>[x.key,x]));
 if(!l.length)return '';
 for(const [n,u] of l){
  const m=typeof u==='string'&&u.match(/^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/(\d+)$/i);
  const repo=m&&Number(m[2])===n?m[1].toLowerCase():null;
  if(!by.has(repo))by.set(repo,[]);
  by.get(repo).push([n,u]);
 }
 let next=0;
 function row(repo,[n,u]){
  const x=rows.get(repo+'#'+n),end=['merged','closed'].includes(x?.state);
  const stale=!end&&(x?.stale||!linked||!side.github.ok||x?.at&&t-at(x.at)>=2);
  const state=stale?'unknown':x?.state||'unknown';
  const why=stale?[]:(x?.why||[]).map(esc);
  if(state==='unknown')why.push('Readiness unknown'+(stale?' · stale data':''));
  if(state==='ready')why.push('Ready to merge');
  if(end)why.push(state==='merged'?'Merged':'Closed without merging');
  const meta=[(x?.head?esc(x.head.slice(0,8)):'Head unknown')+' → '+(x?.base?esc(x.base):'unknown destination')];
  if(!stale&&state!=='unknown'&&['pass','none'].includes(x?.checks))meta.push(x.checks==='pass'?'Checks passed':'No checks reported');
  if(x?.at)meta.push((end?'':'GitHub ')+when(at(x.at)));
  const id='pr-detail-'+next++;
  const a=repo?`<a href="${esc(u)}" aria-label="Pull request ${esc(n)} in ${esc(repo)}" aria-describedby="${id}" target="_blank" rel="noopener">#${esc(n)}</a>`:'#'+esc(n);
  return `<span class="pr-row">${a}<span id="${id}">${why.join(' · ')}${x?`<small>${meta.join(' · ')}</small>`:''}</span></span>`;
 }
 const groups=[...by.keys()].sort((a,b)=>(b===f.p)-(a===f.p)||nm(a).localeCompare(nm(b)));
 const name=r=>groups.some(k=>k!==r&&nm(k)===nm(r))?r:nm(r||f.p);
 return `<div><h2>Pull request${l.length>1?`s <span>${l.length}</span>`:''}</h2><ul class="prs">${groups.map(r=>`<li><span>${esc(name(r))}</span><span>${by.get(r).sort((a,b)=>a[0]-b[0]).map(x=>row(r,x)).join('')}</span></li>`).join('')}</ul></div>`;
}
function localTest(x){
 if(!x)return '';
 return `<dt>Local test</dt><dd class="local-test">${esc(x.label)} · ${esc(x.result)} <time>${when(at(x.at))}</time><small>${x.edits===999?'999+ edits':many(x.edits,'edit')} observed since</small></dd>`;
}
// After landing uses the merge's own clock. The flight log and ETA stay as they were.
const afterTime=x=>when(at(x.at)), afterPR=a=>esc(a.repo)+' #'+esc(a.pr)+(a.base?' → '+esc(a.base):'');
const afterLink=(x,label)=>/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/(?:actions\/runs\/\d+(?:\/job\/\d+)?|commit\/[a-f\d]{40}|deployments)$/i.test(x.u)?link(x.u,label):esc(label);
function afterLines(a,home){
 const lines=[],bad=s=>`<strong>${s}</strong>`, job=a.job;
 for(const j of a.failures){
  if(home&&j.retry?.state==='passed')continue;
  const retry=j.retry?' · '+afterLink(j.retry,j.retry.state==='passed'?'Rerun passed':'Rerun pending')+' '+afterTime(j.retry):'';
  lines.push(`${afterLink(j,home?short(j.n,42):j.n)} ${j.retry?.state==='passed'?'failed':bad('failed')} ${afterTime(j)}${retry}`);
 }
 if(!home){
  if(!job)lines.push('Unknown. No matching job reported.');
  else if(a.state==='unknown')lines.push('Result unknown for '+afterLink(job,job.n)+'.');
  else if(a.state==='passed')lines.push('Checks passed at '+afterTime(job)+' · '+afterLink(job,job.n));
  else if(job.state==='pending'&&!a.failures.some(j=>j.retry?.u===job.u))lines.push(afterLink(job,job.n)+' pending since '+afterTime(job));
 }
 if(a.branch)lines.push('Later passed on '+esc(a.base)+' at '+afterTime(a.branch)+' · '+afterLink(a.branch,a.branch.sha.slice(0,7)));
 for(const d of a.deployments||[]){
  if(home&&d.state!=='failed')continue;
  const state={passed:'succeeded',failed:bad('failed'),pending:'pending',unknown:'status unknown',inactive:'inactive'}[d.state];
  lines.push(afterLink(d,'Deployment')+(d.environment?' to '+esc(d.environment):'')+' '+state+' · '+afterTime(d));
 }
 if(!home&&a.restored)lines.push('Restored at '+afterTime(a.restored)+' · '+afterLink(a.restored,'Commit '+a.restored.sha.slice(0,7))+' · '+afterLink(a.restored.revert,'Earlier revert '+a.restored.revert.sha.slice(0,7)));
 if(a.revert)lines.push(bad('Reverted')+' at '+afterTime(a.revert)+' · '+afterLink(a.revert,'Commit '+a.revert.sha.slice(0,7)));
 return lines.map(s=>`<p>${s}</p>`).join('');
}
const afterHelp='<p class="hint">Checks, deployments and reverts after a merge.</p>';
function afterHome(){
 const rows=[];
 for(const f of raw.values())for(const a of f.after||[]){
  const body=afterLines(a,true);
  if(body)rows.push({f,a,body});
 }
 rows.sort((a,b)=>b.a.merged-a.a.merged);
 return rows.length?`<div class="after"><h2>After landing <span>${rows.length}</span></h2>${afterHelp}<ul>${rows.map(({f,a,body})=>
   `<li><button type="button" data-f="${esc(f.id)}">${sign(f)} ${esc(short(f.n,52))}</button><p>${afterPR(a)}</p>${body}</li>`
 ).join('')}</ul></div>`:'';
}
// Keep an open flight available if a zone change moves its landing to yesterday.
function flightTimes(f){
 return {...f,ph:f.ph.map(([m,...s])=>[at(m),...s]),
  ...Object.fromEntries(['due','slow','first','late'].map(k=>[k,f[k]!=null?at(f[k]):null])),
  told:f.told?.map(([m,s])=>[at(m),s])};
}
const afterFlight=f=>f.after?.length?`<div class="after"><h2>After landing</h2>${afterHelp}<ul>${f.after.map(a=>
 `<li><b>${afterPR(a)}</b>${a.sha?' · '+esc(a.sha.slice(0,7)):''}${afterLines(a,false)}</li>`).join('')}</ul></div>`:'';
// The flight panel shows just the crew of this turn. A wait has to name its child.
function flightCrew(f){
 const c=f.crew,l=c?.members||[],n=f.help||0;
 const roles={review:'Reviewer',research:'Researcher',test:'Tester',design:'Designer',implementation:'Builder',explore:'Explorer'};
 const states={queued:'Queued',working:'Working',waiting:'Waiting',blocked:'Blocked',failed:'Failed',stopped:'Stopped',done:'Done',unknown:'Status unknown'};
 const name=m=>(roles[m.role]||'Helper')+' '+m.id;
 function last(m){
  const act={command:'Command',test:'Test run',edit:'File change',delegate:'Delegation',read:'Read',tool:'Tool call',start:'Started'}[m.activity];
  if(!act)return 'Activity unknown';
  const result={ok:' finished',failed:' failed',running:' in progress',unknown:' · outcome unknown'}[m.outcome]||'';
  const words=m.repeat?`<strong>Same ${act.toLowerCase()} failed ${m.repeat}${m.repeat===99?'+':''} times</strong>`:act+(m.activity==='start'?'':result);
  return words+(m.at?` <time>· ${when(at(m.at))}</time>`:'');
 }
 function branch(parent){
  const children=l.filter(m=>m.parent===(parent.id||0));
  if(!children.length)return '';
  return '<ul>'+children.map(m=>{
   const wait=parent.waiting===m.id;
   return `<li${wait?' class="needed"':''}><div><b>${name(m)}</b><span>${m.waiting?'Waiting':states[m.status]}</span></div>`+
    (wait?`<em>${parent===c?'The flight':name(parent)} is waiting on this helper.</em>`:'')+
    `<small>${last(m)}</small>${branch(m)}</li>`;
  }).join('')+'</ul>';
 }
 function attached(){
  if(!linked||f.stale||!c||f.via!=='t3')return '';
  const current=id=>{const g=by[id];return g&&!g.stale&&g.on===f.on&&g.via==='t3'&&up(phase(g))?g:null};
  const parent=current(c.parent),children=(c.children||[]).map(current).filter(g=>g?.crew?.parent===f.id);
  const back=parent?`<dt>Parent</dt><dd><button class="crew-link" type="button" data-f="${esc(parent.id)}">${esc(parent.cs)}</button></dd>`:'';
  if(!children.length)return back;
  return back+`<dt>Attached</dt><dd>${children.length}${c.more?'+':''} active flight${children.length===1?'':'s'}</dd>`+
   '<dd class="crew-flights"><ul aria-label="Attached flights">'+children.map(g=>{
    const s=phase(g),wait=c.flight===g.id;
    return `<li><button type="button" data-f="${esc(g.id)}"><b>${wait?'<em>Waiting on </em>':''}${esc(g.cs)}</b>`+
     `<span>${esc(s[3]||NOW[s[1]])}</span><span class="crew-title">${esc(g.n)}</span><small>${last(g.crew)}</small></button></li>`;
   }).join('')+'</ul></dd>';
 }
 const missing=n-l.filter(m=>!['done','failed','stopped'].includes(m.status)).length;
 return (c?.activity?`<dt>Last action</dt><dd class="flight-action">${last(c)}</dd>`:'')+attached()+
  (n||l.length?`<dt>With it</dt><dd>${n?helpers(n)+' working':'No helpers working'}</dd>`+
   `<dd class="flight-crew" aria-label="Flight crew">${c?branch(c):''}`+
   (missing>0?`<small>${l.length?helpers(missing)+' more. ':''}Helper details unavailable.</small>`:'')+'</dd>':'');
}
function luggageSummary(b){
 const parts=[];
 if(b.dirty.length)parts.push(many(b.dirty.length,'uncommitted file'));
 if(b.commits.length)parts.push(many(b.commits.length,b.fresh?'unpushed commit':'local commit'));
 if(b.unused)parts.push('Unused worktree');
 return esc(parts.join(', ')+(b.branch?' on '+b.branch:' on a detached HEAD'));
}
const luggageHelp='Local changes or unused folders left after a task.';
const hasLost=f=>f?.luggage?.some(b=>b.state==='lost');
// Keep a send across panel changes. A live launch status wins even if the POST is still in flight.
const cleanupRequests=new Map();
let bulkCleanup;
function cleanupFor(b){
 const c=b.state==='lost'&&b.cleanup;
 if(!c||typeof c.token!=='string'||!/^[a-f0-9]{32}$/.test(c.token))return;
 return c.state==='ready'?cleanupRequests.get(c.token)||c:c;
}
// A fresh flight also restores a cancelled request that never left the tower.
// A lost reply is different: even a ready report can't rule out a launch still in progress.
function reconcileCleanup(flights){
 if(!cleanupRequests.size)return;
 for(const f of flights)for(const b of f.luggage||[]){
  const c=b.cleanup;
  if(c&&(c.state!=='ready'||['rejected','partial','queued'].includes(cleanupRequests.get(c.token)?.state)))cleanupRequests.delete(c.token);
 }
}
// Include all current reports, even yesterday's flights and those below the four shown on the tower.
function readyCleanups(){
 const items=[];
 for(const f of raw.values())for(const b of f.luggage||[]){
  const c=cleanupFor(b);
  if(c?.state==='ready')items.push({flight:f.id,token:c.token});
 }
 return items;
}
async function sendCleanup(token){
 const all=token==='all';
 if(may!==true||!linked||(all&&(sel.k!=='home'||bulkCleanup?.state==='sending')))return;
 const items=readyCleanups().filter(x=>all||sel.k==='flight'&&x.flight===sel.id&&x.token===token);
 if(!items.length)return;
 function set(result){
  for(const {token} of items)cleanupRequests.set(token,{token,...result});
  if(all)bulkCleanup={...result,items};
  drawPanel();
 }
 set({state:'sending'});
 let result={state:'unknown'};
 try{
  const r=await fetch(all?'cleanup-all':'cleanup',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify(all?{items}:items[0]),signal:AbortSignal.timeout(15000)});
  const j=await r.json();
  if(r.ok&&j.ok===true){
   if(!all)result={state:'queued'};
   // Partial replies give counts only. Wait for live status before calling any one item queued.
   else if([j.queued,j.skipped].every(n=>Number.isInteger(n)&&n>=0)&&j.queued+j.skipped===items.length)
    result={state:j.skipped?'partial':'queued',queued:j.queued,skipped:j.skipped};
  }else if(r.status===409||r.status===403)result={state:'rejected',error:j.error||'The tower declined the cleanup request.'};
 }catch{} // A lost reply doesn't mean the request failed. Don't offer a second send.
 set(result);
}
function bulkNote(){
 if(!bulkCleanup)return '';
 const {items,state,error,queued,skipped}=bulkCleanup;
 const states=[];
 for(const {flight,token} of items){
  const b=raw.get(flight)?.luggage?.find(b=>b.cleanup?.token===token);
  if(b)states.push(cleanupFor(b)?.state);
 }
 if(state==='sending'&&states.includes('sending'))return 'Sending cleanup requests…';
 if(state==='rejected'&&states.includes('rejected'))return error;
 if(state==='unknown'&&states.includes('unknown'))return 'Launch status unknown. Check T3 before sending again.';
 if(state==='partial'){
  if(states.includes('partial'))return `${queued} queued, ${skipped} skipped. Reload to check skipped items.`;
  if(states.includes('ready')||states.includes('queued'))return `${skipped} skipped in the last request.`;
 }
 const waiting=states.filter(s=>s==='queued').length;
 if(!waiting)return '';
 return waiting===queued?`${waiting} queued, 0 skipped.`:`${waiting} still queued.`;
}
function cleanupAll(lost){
 if(may!==true)return '';
 const n=readyCleanups().length, busy=bulkCleanup?.state==='sending',note=bulkNote();
 const total=lost.reduce((sum,f)=>sum+f.luggage.filter(b=>b.state==='lost').length,0);
 const count=n===total&&n===lost.length?'':`${n} of ${total} items ready. `;
 const button=n&&!busy?`<button type="button" class="pri" data-cleanup="all" aria-describedby="bulk-note"${linked?'':' disabled'}>Send all to cleanup (${n})</button>`+
  `<p id="bulk-note" class="hint">${linked?count+'Starts one T3 thread per project on each original machine. Open a flight to send one item.':'Reconnect to send these for cleanup.'}</p>`:'';
 return button||note?`<div class="cleanup-all">${button}${note?`<p role="status"${button?'':' data-cleanup="all" tabindex="-1"'}>${esc(note)}</p>`:''}</div>`:'';
}
function cleanupDetails(f,b){
 const c=cleanupFor(b);
 if(!c)return '';
 const on=esc(f.on),key=`data-cleanup="${c.token}"`;
 if(c.state==='ready'){
  if(may!==true)return '<p class="calm">Use a device that can answer questions to send this for cleanup.</p>';
  return `<p class="calm" id="launch-${c.token}">${linked?'Starts a new T3 agent on '+on+'.':'Reconnect to send this for cleanup.'}</p>`+
   `<button type="button" class="sec" ${key} aria-describedby="launch-${c.token}"${linked?'':' disabled'}>Send to cleanup agent</button>`;
 }
 const message={sending:'Sending cleanup request…',queued:`Cleanup queued for ${on}.`,started:`Cleanup agent started on ${on}.`,
  partial:'Waiting for the tower to confirm which items were queued.',
  failed:`Cleanup agent couldn’t start on ${on}.`,unknown:`Launch status unknown. Check T3 on ${on} before sending again.`,
  rejected:esc(c.error)}[c.state];
 const thread=c.state==='started'&&/^https:\/\/app\.t3\.codes\/threads\/[\w%-]+\/[\w%-]+$/.test(c.url);
 return `<p role="status" ${thread?'':key+' tabindex="-1"'}>${message}</p>`+
  (thread?`<a class="sec" ${key} href="${esc(c.url)}" target="_blank" rel="noopener">Open cleanup thread</a>`:'');
}
function lostLuggage(){
 const lost=[...raw.values()].filter(hasLost).sort((a,b)=>b.ph.at(-1)[0]-a.ph.at(-1)[0]);
 if(!lost.length)return '';
 return `<div class="luggage"><h2>Lost luggage <span>${lost.length}</span></h2><p class="hint">${luggageHelp}</p>${cleanupAll(lost)}${lost.slice(0,4).map(f=>{
   const b=f.luggage.find(b=>b.state==='lost');
   const sample=b.dirty[0]||b.commits[0]||b.tree;
   return item(f,luggageSummary(b)+'. '+esc(f.on)+'. '+esc(short(sample,48)),1);
 }).join('')}</div>`;
}
function luggageDetails(f){
 const firstLost=f.luggage?.find(b=>b.state==='lost');
 return (f.luggage||[]).map((b,i,bags)=>{
   const title={lost:'Lost luggage',pending:'Pending handoff',unconfirmed:'Unconfirmed'}[b.state];
   const heading=b.state==='lost'&&bags[i-1]?.state==='lost'?'':`<dt>${title}</dt>`;
   const help=b===firstLost?`<dd class="hint">${luggageHelp}</dd>`:'';
   const parent=by[b.parent],note=b.state==='pending'?'Waiting for the parent flight.':b.missingParent?'The parent flight is unknown.':
     b.unused?'Check whether the worktree is still needed.':b.dirty.length?'Review the files before cleaning up.':b.fresh?'Check whether these commits need pushing.':'';
   return heading+help+`<dd class="luggage"><p>${luggageSummary(b)}.</p>`+
     (b.tree?`<p>Worktree ${esc(b.tree)}</p>`:'')+
     (b.repo&&b.repo!==f.p?`<p>${esc(b.repo)}</p>`:'')+
     `<ul class="files">${[...b.dirty,...b.commits].map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`+
     (b.commits.length&&!b.fresh?'<p>Push status unknown. Check the remote.</p>':'')+
     (note?`<p>${note}</p>`:'')+
     (parent?`<button class="txt" type="button" data-f="${esc(parent.id)}">Open ${esc(parent.cs)}</button>`:'')+
     `<p class="calm">Checked ${when(at(b.checked))}</p>`+cleanupDetails(f,b)+'</dd>';
 }).join('');
}
const views={
clash(id){const g=group(id);if(!g)return `<div>${back}<h2 class="big" tabindex="-1">All clear</h2><p class="why">They’re no longer in each other’s way.</p></div>`;
 const two=g.up.length>1,same=g.l.some(c=>c.same),old=g.l.filter(c=>c.kind==='under'),done=[...new Map(old.map(c=>[c.pr.k,c.pr])).values()].sort((a,b)=>b.at-a.at),it=g.n>1?'them':'it',v=g.l.every(c=>c.useful===true)?1:g.l.every(c=>c.useful===false)?0:null;
 return `<div>${back}<p class="calm">${dot(g.p)}${esc(nm(g.p))}</p><h2 class="big" tabindex="-1" style="margin-top:6px">${esc(topic(g))}</h2><p class="why">${two?(same?'They’re working in the same folder, so one can overwrite the other’s work.':'Each has its own copy. The one that lands second has to fit around the first, or it can undo it.'):`Another change to ${it} landed after this agent started, and it hasn’t picked that up yet.`}</p></div><div><h2>What you can do</h2><p class="calm">${two?(same?'Ask one of them to wait until the other is done.':'Let one land first, then ask the other to update before it lands.'):'Ask it to update before it lands.'} Nobody has been told, and nothing is on hold.</p></div><div><h2>In the air</h2>${g.up.map(i=>by[i]).sort((a,b)=>(a.due??1e9)-(b.due??1e9)).slice(0,5).map(f=>item(f,esc(phase(f)[3]||NOW[phase(f)[1]])+'. '+arrival(f)+'.')).join('')}${g.up.length>5?`<p class="calm">And ${g.up.length-5} more, marked on the scope.</p>`:''}</div>${done.length?`<div><h2>Already landed</h2><ul class="ld two">${done.slice(0,6).map(p=>`<li><time>${when((p.at-day0)/6e4)}</time>${link(p.u,p.n)}</li>`).join('')}</ul></div>`:''}<div><h2>${g.n>1?'Files':'File'}</h2><ul class="files">${g.files.slice(0,8).map(p=>`<li>${esc(p)}</li>`).join('')}</ul>${g.n>8?`<p class="calm">And ${g.n-8} more.</p>`:''}</div>${may?`<div><h2>Was this worth telling you?</h2><div class="tries">${[['Yes',1],['False alarm',0]].map(([w,n])=>`<button type="button" data-mark="${n}" aria-pressed="${v===n}">${w}</button>`).join('')}</div><p class="note calm" role="status">${markErr||(v===null?'':'Noted, and kept on record.')}</p></div>`:''}`},
home(){
 const h=holding();
 const bad=F.filter(f=>phase(f)[3]&&up(phase(f)));
 const lt=F.filter(f=>late(f)&&!phase(f)[3]).sort((a,b)=>a.first-b.first);
 const l=ended('land'),x=ended('stop');
 return (h.length>3?`<p class="calm">And ${h.length-3} more on the board.</p>`:'') +
   (groups.length?`<div><h2>Careful <span>${groups.length}</span></h2><p class="hint">Changes that could conflict.</p>${groups.slice(0,4).map(caution).join('')}</div>`:'') +
   warnings() +
   (bad.length?`<div><h2>Stuck <span>${bad.length}</span></h2>${bad.slice(0,4).map(f=>item(f,esc(nm(f.p))+'. '+esc(phase(f)[2])+' '+when(phase(f)[0])+'.',1)).join('')}</div>`:'') +
   (lt.length?`<div><h2>Running late <span>${lt.length}</span></h2>${lt.slice(0,4).map(f=>item(f,esc(nm(f.p))+'. Was due '+when(f.first)+(f.due!=null?', now '+when(f.due):'')+'.',1)).join('')}</div>`:'') +
   lostLuggage() +
   (x.length?`<div><h2>Stopped today <span>${x.length}</span></h2>${x.slice(0,3).map(f=>item(f,esc(nm(f.p))+'. '+esc(phase(f)[2])+' at '+clock(phase(f)[0])+'.')).join('')}</div>`:'') +
   afterHome() +
   `<div><h2>Landed today <span>${l.length}</span></h2>` +
   (l.length?`<ul class="ld">${l.slice(0,7).map(f=>
     `<li><time>${clock(phase(f)[0])}</time><button type="button" data-f="${esc(f.id)}">${dot(f.p)}${esc(f.n)}</button><span${gap(f,phase(f))<-GRACE?' class="lt"':''}>${off(f)||'took '+took(f)}</span></li>`
   ).join('')}</ul>${l.length>7?'<a class="txt" style="display:inline-flex;align-items:center" href="#board" data-all="1">See all '+l.length+'</a>':''}`:'<p class="calm">Nothing yet.</p>') +
   `</div>`
},
flight(id){
 const f=by[id]||(raw.has(id)&&flightTimes(raw.get(id)));
 if(!f)return gone('This flight');
 const s=phase(f);
 return `<div>${back}<p class="sign">${sign(f)}${also(f)}</p><p class="calm">${dot(f.p)}${esc(nm(f.p))}</p>` +
   `<h2 class="big" tabindex="-1" style="margin-top:6px">${esc(f.n)}</h2></div>` +
   `<div><p class="eta">${arrival(f,s)}</p>${f.stale?`<p>${esc(f.on)} has gone quiet, so this may be out of date.</p>`:`${why(f,s)?`<p>${why(f,s)}</p>`:''}`}</div>` +
   `<!--asks-->` +
   (groupOf(id)?`<div>${caution(groupOf(id))}</div>`:'') +
   `<dl><dt>Status</dt><dd>${esc(s[3]||NOW[s[1]])}</dd>` +
   (f.at?`<dt>Working on</dt><dd>${esc(f.at)}</dd>`:'') +
   luggageDetails(f) +
   '<dt>Airspeed</dt><dd class="ai"></dd>' + elevation(f) +
   `<dt>Machine</dt><dd>${esc(f.on||'Not known, only seen on GitHub')}</dd>` +
   `<dt>Agent</dt><dd>${esc(f.by)}${f.via?', in '+VIA[f.via]:''}</dd>` +
   (up(s)?flightCrew(f):'') +
   localTest(f.local) +
   `<dt>${up(s)?'In the air':'Took'}</dt><dd>${up(s)?span(t-begun(f)):took(f)}</dd>` +
   (serving(id).length?`<dt>Checks</dt><dd>${serving(id).slice(0,4).map(([j,s])=>
     `<span class="sv">${j.u?link(j.u,j.n):esc(j.n)}, ${esc(s)}</span>`
   ).join('')}${serving(id).length>4?`<span class="sv">and ${serving(id).length-4} more</span>`:''}</dd>`:'') +
   `</dl>` +
   pulls(f) +
   afterFlight(f) +
   `<div><h2>So far</h2><ul class="log">${[
     ...f.ph.map(p=>[p[0],p[1]==='hold'?'Stopped to ask you':p[2]]),
     ...(f.told||[]).map(a=>[a[0],'You answered “'+a[1]+'”'])
   ].sort((a,b)=>a[0]-b[0]).map(p=>`<li><time>${when(p[0])}</time><span>${esc(p[1])}</span></li>`).join('')}</ul></div>` +
   (opens(f)?`<p class="links">${link(f.u,'Open in '+VIA[f.via])}</p>`:'')
},
project(id){if(!P[id])return gone(nm(id));const a=F.filter(f=>f.p===id&&up(phase(f))).sort((a,b)=>rank(a)-rank(b)||(a.due??1e9)-(b.due??1e9)||aloft(a)-aloft(b)),l=ended('land').filter(f=>f.p===id);
 return `<div>${back}<h2 class="big" tabindex="-1">${dot(id)}${esc(nm(id))}</h2><p class="why">${a.length?(a.length===1?'One plane':a.length+' planes')+' in the air':'Nothing in the air'}${l.length?', '+l.length+' landed today':''}.</p></div>${groups.some(g=>g.p===id)?`<div>${groups.filter(g=>g.p===id).map(caution).join('')}</div>`:''}${a.length?`<div>${a.map(f=>item(f,esc((phase(f)[3]||NOW[phase(f)[1]]))+'. '+arrival(f)+'.',phase(f)[3]||late(f))).join('')}</div>`:''}${l.length?`<div><h2>Landed today</h2><ul class="ld">${l.slice(0,12).map(f=>`<li><time>${clock(phase(f)[0])}</time><button type="button" data-f="${esc(f.id)}">${esc(f.n)}</button><span${gap(f,phase(f))<-GRACE?' class="lt"':''}>${off(f)||'took '+took(f)}</span></li>`).join('')}</ul></div>`:''}`}};
const panel=$('#panel'), turn=$('#turn'), narrow=()=>innerWidth<=1120;
function fill(el,h){if(el.h===h)return;const d=el.contains(document.activeElement)&&document.activeElement.dataset,k=d&&['f','c','mark','go','cleanup','refresh'].find(k=>d[k]!==undefined),v=k&&d[k];el.innerHTML=el.h=h;if(k)el.querySelector(`[data-${k}="${CSS.escape(v)}"]`)?.focus({preventScroll:true})}
const [pTop,pAsk,pRest]=['part','','part'].map(c=>{const d=document.createElement('div');d.className=c;panel.append(d);return d});pAsk.innerHTML='<h2>Needs you</h2><div class="asks"></div><p class="calm">Nothing right now.</p>';
function drawPanel(){
 const at=sel.k==='flight'&&by[sel.id]&&sel.id,[a,b]=views[sel.k](sel.id).split('<!--asks-->'),thin=narrow(),l=asked(),here=at?asked(at):thin?[]:l;
 drawBriefing();
 fill(pTop,b===undefined?sel.k==='home'?'':a:a);if(sel.k==='fuel')paintRefresh();fill(pRest,b===undefined?sel.k==='home'?a:'':weatherHint(at)+b);
 place(turn,thin?l.filter(c=>!here.includes(c)):[]);place(pAsk.children[1],here);pAsk.classList.toggle('alone',!!at);pAsk.hidden=at?!here.length:sel.k!=='home'||thin&&l.length>0;pAsk.children[2].hidden=l.length>0;
}

let markErr='';
async function mark(n){const g=group(sel.id);if(!g)return;const now=g.l.every(c=>c.useful===!!n)?null:!!n;
 try{const r=await fetch('mark',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ids:g.l.map(c=>c.id),useful:now})}),j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'The tower didn’t take it. Try again.');markErr='';for(const c of g.l)c.useful=now}catch(e){markErr=e instanceof TypeError?'The tower didn’t answer. Try again.':esc(e.message)}tick(0,true)}

// ---- fuel: one gauge for each subscription, the one in most trouble first
// Inline provider marks for fuel gauges. Claude, OpenAI (Codex), Grok and Cursor:
// Gil Barbara / gilbarbara/logos, gilbarbara/logos@d6960edc1b7309d392c76e40d3a320df7f9ff85c,
// CC0-1.0, trademarks of their owners. Muse: T3 Muse client mark (gradient paths are
// monochrome). Antigravity: T3's bundled PNG, inlined in SVG. No remote refs or side effects.
const fuelIcon = (() => {
  const marks = new Map([
    ['claude', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 256 257" fill="currentColor" stroke="none" style="fill:currentColor;stroke:currentColor" xmlns="http://www.w3.org/2000/svg" fill-rule="evenodd" clip-rule="evenodd"><path d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z"/></svg>'],
    ['codex', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="100 100 411 411" fill="currentColor" stroke="none" style="fill:currentColor;stroke:currentColor" xmlns="http://www.w3.org/2000/svg" fill-rule="evenodd" clip-rule="evenodd"><path d="M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z"/></svg>'],
    ['grok', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 256 246" fill="currentColor" stroke="none" style="fill:currentColor;stroke:currentColor" xmlns="http://www.w3.org/2000/svg" fill-rule="evenodd" clip-rule="evenodd"><path d="M63.8307299,56.8426545 C91.2989169,29.362978 131.465298,21.9776085 165.542128,34.9726459 L167.855892,35.8902557 C175.501463,38.7335174 182.164746,42.7796414 187.363427,46.5414469 L158.506099,59.882758 C131.637157,48.5973415 100.857492,56.2740175 82.0711204,75.0832754 C56.6656274,100.496833 51.5320736,144.566967 81.3069473,173.04336 L-1.42108547e-14,245.764227 C4.29613789,239.840925 9.45698399,234.190695 14.7493257,228.586421 L20.5645541,222.456072 L23.1726477,219.681571 C38.703877,203.027306 51.983468,185.912092 43.6693415,162.973056 L42.9033683,160.992465 C28.3109637,125.495663 36.8086459,83.896995 63.8307299,56.8426545 Z M220.785826,35.2560304 L256,0 L245.871984,14.068605 C224.778304,43.78544 215.415895,62.4930162 224.761831,102.727911 L224.69655,102.66263 C231.927394,133.390838 224.194269,167.466048 199.225391,192.464878 C167.746834,224.002573 117.372848,231.022982 75.8893821,202.634909 L104.811992,189.227703 C131.287711,199.638122 160.254097,195.066907 181.071863,174.224565 C201.890397,153.381454 206.565294,123.024196 196.101882,97.7634735 C194.113496,92.9733751 188.149873,91.7706665 183.977257,94.8542395 L98.8698734,157.755289 L220.785826,35.1466653 L220.785826,35.2560304 Z"/></svg>'],
    ['cursor', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 256 292" fill="currentColor" stroke="none" style="fill:currentColor;stroke:currentColor" xmlns="http://www.w3.org/2000/svg" fill-rule="evenodd" clip-rule="evenodd"><path d="M250.893602,69.0751021 L134.060762,1.62238752 C130.309123,-0.544129173 125.679907,-0.544129173 121.928268,1.62238752 L5.10091271,69.0751021 C1.9471226,70.8960731 0,74.2637724 0,77.9111993 L0,213.930053 C0,217.571995 1.9471226,220.94518 5.10091271,222.766151 L121.933753,290.218865 C125.685392,292.385382 130.314608,292.385382 134.066247,290.218865 L250.899087,222.766151 C254.052877,220.94518 256,217.57748 256,213.930053 L256,77.9111993 C256,74.2692573 254.052877,70.8960731 250.899087,69.0751021 L250.893602,69.0751021 Z M243.55487,83.3631425 L130.76985,278.711645 C130.007456,280.028009 127.994515,279.490494 127.994515,277.965705 L127.994515,150.053463 C127.994515,147.497521 126.628787,145.13355 124.412907,143.850095 L13.6408279,79.8967158 C12.3244633,79.1343214 12.8619788,77.1213805 14.3867678,77.1213805 L239.956807,77.1213805 C243.159961,77.1213805 245.161932,80.5932921 243.560355,83.3686274 L243.55487,83.3686274 L243.55487,83.3631425 Z"/></svg>'],
    ['muse', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 287.56 191" fill="currentColor" stroke="none" style="fill:currentColor;stroke:none" xmlns="http://www.w3.org/2000/svg"><path d="m31.06,125.96c0,10.98 2.41,19.41 5.56,24.51 4.13,6.68 10.29,9.51 16.57,9.51 8.1,0 15.51-2.01 29.79-21.76 11.44-15.83 24.92-38.05 33.99-51.98l15.36-23.6c10.67-16.39 23.02-34.61 37.18-46.96 11.56-10.08 24.03-15.68 36.58-15.68 21.07,0 41.14,12.21 56.5,35.11 16.81,25.08 24.97,56.67 24.97,89.27 0,19.38-3.82,33.62-10.32,44.87-6.28,10.88-18.52,21.75-39.11,21.75l0-31.02c17.63,0 22.03-16.2 22.03-34.74 0-26.42-6.16-55.74-19.73-76.69-9.63-14.86-22.11-23.94-35.84-23.94-14.85,0-26.8,11.2-40.23,31.17-7.14,10.61-14.47,23.54-22.7,38.13l-9.06,16.05c-18.2,32.27-22.81,39.62-31.91,51.75-15.95,21.24-29.57,29.29-47.5,29.29-21.27,0-34.72-9.21-43.05-23.09-6.8-11.31-10.14-26.15-10.14-43.06z"/><path d="m24.49,37.3c14.24-21.95 34.79-37.3 58.36-37.3 13.65,0 27.22,4.04 41.39,15.61 15.5,12.65 32.02,33.48 52.63,67.81l7.39,12.32c17.84,29.72 27.99,45.01 33.93,52.22 7.64,9.26 12.99,12.02 19.94,12.02 17.63,0 22.03-16.2 22.03-34.74l27.4-.86c0,19.38-3.82,33.62-10.32,44.87-6.28,10.88-18.52,21.75-39.11,21.75-12.8,0-24.14-2.78-36.68-14.61-9.64-9.08-20.91-25.21-29.58-39.71l-25.79-43.08c-12.94-21.62-24.81-37.74-31.68-45.04-7.39-7.85-16.89-17.33-32.05-17.33-12.27,0-22.69,8.61-31.41,21.78z"/><path d="m82.35,31.23c-12.27,0-22.69,8.61-31.41,21.78-12.33,18.61-19.88,46.33-19.88,72.95 0,10.98 2.41,19.41 5.56,24.51l-26.48,17.44c-6.8-11.31-10.14-26.15-10.14-43.06 0-30.75 8.44-62.8 24.49-87.55 14.24-21.95 34.79-37.3 58.36-37.3z"/></svg>'],
    ['antigravity', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 128 128" fill="none" stroke="currentColor" style="fill:none;stroke:none" xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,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" width="128" height="128"/></svg>'],
    ['unknown', '<svg class="provider-mark" aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" style="fill:none;stroke:none" xmlns="http://www.w3.org/2000/svg"><path d="M6.1 6.2V4.7a2.9 2.9 0 0 1 5.8 0v1.5M4.1 7.5h9.8q1.9.1 1.9 2v4.2q0 2-1.9 2H4.1q-1.9 0-1.9-2V9.5q0-1.9 1.9-2zm4.9 2.1v3.1" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>'],
  ]);
  return app => marks.get(app) ?? marks.get('unknown');
})();
const on=when, BAD=['empty','critical','low','short'], whole=n=>Math.floor(n).toLocaleString('en-US');
const spare=k=>k.level==='empty'&&k.credits>=1, worst=k=>k.limits.find(l=>l.id===k.by);
const trouble=k=>{const l=worst(k),of=l.name?` for ${l.name}`:'';return k.level==='empty'?`${k.name} is out of fuel${of}`:k.level==='short'?`${k.name} won’t last until it refills${of&&', '+of.slice(1)}`:`${k.name} is down to ${l.left}%${of}`};
const outlook=l=>[l.dry?`Runs out about ${on(at(l.dry))} at this pace.`:'',l.resets?`Refills ${on(at(l.resets))}.`:''].filter(Boolean).join(' ');
const room=()=>innerWidth>=1440?6:innerWidth>=1280?4:innerWidth>1000?3:innerWidth>760?2:1; // shrink to a count, then open the details for every tank
const dial=k=>{const a=Math.PI*(1-k.left/100),x=Math.cos(a),y=Math.sin(a);return `<svg class="fuel-dial" width="34" height="21" viewBox="-17 -17 34 21" aria-hidden="true"><path class="rim" d="M-14 0A14 14 0 0 1 14 0"/>${k.left>=1?`<path class="lvl" d="M-14 0A14 14 0 0 1 ${(14*x).toFixed(1)} ${(-14*y).toFixed(1)}"/>`:''}<path class="pin" d="M0 0 ${(9.5*x).toFixed(1)} ${(-9.5*y).toFixed(1)}"/><circle r="2.2"/></svg>`};
const fuelIconFor=(app,family)=>fuelIcon(app).replace('class="provider-mark"',`class="provider-mark${family?' provider-mark--'+family:''}"`);
function gauges(){
 const el=$('#fuel'),n=room(),l=side.fuel.filter(k=>k.level);el.hidden=!l.length&&!side.copy&&!side.refresh?.local&&!side.refresh?.reporters;if(el.hidden)return;
 const shown=l.slice(0,n);
 const h=shown.map(k=>{const match=/^Grok Build ([12])$/.exec(k.name);return `<span class="tank ${k.level}" title="${esc(k.name)}">${fuelIconFor(k.app,match?'grok':'')}${dial(k)}<b>${k.left}%</b>${match?`<sup>${match[1]}</sup>`:''}</span>`}).join('')+(l.length>n?`<span class="more">+${l.length-n}</span>`:'')||'<span class="tank">Fuel</span>';if(el.h!==h)el.innerHTML=el.h=h;
 el.setAttribute('aria-label','Fuel. '+(l.map(k=>`${k.name} ${k.left}% left`).join(', ')||(side.copy?'The usage record needs a backup':'Check usage')));el.setAttribute('aria-pressed',String(sel.k==='fuel'));
}
const warnings=()=>{const l=side.fuel.filter(k=>BAD.includes(k.level));return l.length?`<div><h2>Low on fuel <span>${l.length}</span></h2><p class="hint">Subscriptions that are low or may run out early.</p>${l.slice(0,4).map(k=>`<button type="button" class="it c${k.level==='empty'?' out':''}" data-go="fuel"><b>${esc(trouble(k))}</b><span>${spare(k)?'Running on its credits. ':''}${outlook(worst(k))}</span></button>`).join('')}</div>`:''};
const SPAN=m=>m===10080?'Week':m%1440===0?m/1440+' days':m%60===0?m/60+' hours':m+' min';
// what a full plan is worth. The tower words it, so the page and /state say the same
const worthDate=x=>new Date(x).toLocaleDateString('en-US',{timeZone,month:'long',day:'numeric'});
const worthText=w=>typeof w.text==='string'&&validDate(w.through)&&w.through>0?w.text.replace(/, through [A-Z][a-z]+ \d{1,2}\.$/,', through '+worthDate(w.through)+'.'):w.text;
const worth=k=>k.worth?`<p class="worth">${esc(worthText(k.worth))}</p>${k.worth.notes.length?`<p class="calm">${esc(k.worth.notes.join(' '))}</p>`:''}`:'';
const WORTH='A plan’s worth is what the same work would cost at API prices, without charges the plan doesn’t have. CTC prices the use in your logs, then divides that by the share of the bar it used up. A point is 1% of the bar. It isn’t a bill.';
const date=x=>new Date(x).toLocaleDateString([],{timeZone,month:'short',day:'numeric'});
const copied=c=>c?`<p class="hint copy">${c.failed?'The last backup of the usage record failed. '+(c.at?`The last good one is from ${date(c.at)}.`:'There’s no good one yet.'):`The usage record was last backed up ${date(c.at)}.`}</p>`:'';
let requesting=false, refreshError='';
function paintRefresh(){
 const button=$('[data-refresh]'),status=$('#usage-status'),r=side.refresh||{},busy=requesting||r.busy;
 button.setAttribute('aria-disabled',String(busy||!linked));
 button.setAttribute('aria-busy',String(!!busy));
 const note=!linked?'Waiting for the tower.':refreshError||(busy?'Checking usage…':
  !r.since?'Checks every 10 minutes.':r.failed?'Couldn’t check usage. Try again.':
  r.missing?.length?'No fresh reading from '+list(r.missing)+'.':
  r.reported===false?'Some machines have no new reading.':
  !r.missing&&!r.reported?'No provider readings available.':'Usage checked.');
 if(status.textContent!==note)status.textContent=note;
}
async function refreshUsage(){
 if(requesting||side.refresh?.busy||!linked)return;
 requesting=true;refreshError='';paintRefresh();
 try{
  const r=await fetch('refresh-usage',{method:'POST',headers:{'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error();
  const started=await r.json();
  if(started.since>(side.refresh?.since||0))side.refresh={...side.refresh,...started};
 }catch{refreshError='Couldn’t start the check. Try again.'}
 finally{requesting=false;if(sel.k==='fuel')paintRefresh()}
}
const readAt=(ms,older)=>{const m=at(ms),age=t-m;return on(m)+(age>=(older?1:15)?` (${span(age)} ago)`:'')};
const limitNote=(m,mixed,oldest,newest)=>{const mr=Number.isFinite(m.read)?m.read:oldest;return [m.level==='empty'?'Empty.':'',outlook(m)||(m.left===100?'Full.':''),m.paced&&!m.dry?'It lasts at this pace.':'',mixed?`Last read ${readAt(mr,mr<newest)}.`:''].filter(Boolean).join(' ')};
views.fuel=()=>{const l=side.fuel.filter(k=>k.level),x=side.fuel.filter(k=>!k.level),dark=side.dark.filter(name=>!l.some(k=>k.name===name));
 return `<div>${back}<h2 class="big" tabindex="-1">Fuel</h2><p class="why">What’s left of each subscription. Machines on the same account share a tank.</p><div class="usage-check"><button type="button" class="sec" data-refresh="usage" aria-describedby="usage-status">Refresh</button><p class="calm" role="status" id="usage-status"></p></div>${side.fuel.some(k=>k.worth)?`<p class="hint">${WORTH}</p>`:''}${copied(side.copy)}</div>${l.map(k=>{const reads=k.limits.map(m=>m.read).filter(Number.isFinite),oldest=reads.length?Math.min(...reads):k.read,newest=reads.length?Math.max(...reads):k.read,mixed=reads.length>1&&newest-oldest>=60e3;return `<div class="tk"><h2>${fuelIconFor(k.app,/^grok/.test(k.app)?'grok':'')}${esc(k.name)}</h2>${k.limits.map(m=>`<div class="lim ${m.level||''}"><p><span>${esc((m.name?m.name+', ':'')+(m.name?SPAN(m.mins).toLowerCase():SPAN(m.mins)))}</span><b>${m.left}% left</b></p><div class="bar2" aria-hidden="true"><i style="width:${m.left}%"></i></div><p class="calm">${limitNote(m,mixed,oldest,newest)}</p></div>`).join('')}${k.credits>=1?`<p class="calm">${spare(k)?'Running on credits':'Credits in reserve'}: ${whole(k.credits)}.</p>`:''}${mixed?'':`<p class="calm">Last read ${readAt(oldest)}.</p>`}${worth(k)}</div>`}).join('')}${x.length||dark.length?`<div><h2>No reading</h2>${x.map(k=>`<p class="calm">${esc(k.name)}. Last read ${date(k.read)}. It has refilled since.</p>${worth(k)}`).join('')}${dark.length?`<p class="calm">${esc(list(dark))} ${dark.length>1?'don’t':'doesn’t'} say what’s left.</p>`:''}</div>`:''}`};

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
const lands=(f,s)=>s[1]==='land'||s[1]==='stop'?s[0]:s[1]==='hold'?null:f.due??null;
const note=(f,s)=>{const m=lands(f,s),d=m!==null&&!isToday(m)?' '+day(m):'';if(s[1]==='land')return (gap(f,s)===null?'Landed':arrival(f,s).split(',')[0]+', landed')+d;if(s[1]==='stop')return 'Stopped'+d;if(s[1]==='hold')return 'Waiting for '+span(t-s[0]);return late(f,s)?'<span class="lt">Late</span>, was '+when(f.first):f.due!=null?'ETA'+d:f.first!=null?'ETA not known':'ETA not known yet'};
const few=f=>{const l=prs(f);return l.slice(0,2).join(', ')+(l.length>2?' +'+(l.length-2):'')};
const tx=c=>`<span class="tx ${c}"><span></span></span>`, spoken='<span class="vh"></span>';
function newRow(f){const r=document.createElement('tr');r.dataset.f=f.id;
 r.innerHTML=`<td><b class="vh"></b>${tiles(Math.max(7,f.cs.length))}${tx('pr')}</td><td>${tx('job')}<small class="board-speed"></small></td><td>${tx('pj')}</td><td>${tx('by')}${tx('on')}</td><td>${spoken}${tiles(9)}</td><td>${spoken}${tiles(8)}<span aria-hidden="true">${tx('nt')}</span></td>`;
 r.speed=r.querySelector('.board-speed');
 r.w=[...r.querySelectorAll('.flap')].map(w=>[...w.children]);r.w.flat().forEach(s=>{s.c=s.to=' ';s.k=s.tk='';face(s,' ','')});r.x=[...r.querySelectorAll('.tx')];r.v=[...r.querySelectorAll('.vh')];return r}
function drawBoard(){
 const l=F.filter(f=>{const s=phase(f);return up(s)||isToday(s[0])&&(boardAll||t-s[0]<60)}).sort((a,b)=>{const x=phase(a),y=phase(b);return rank(a)-rank(b)||(up(x)?(a.due??1e9)-(b.due??1e9)||aloft(a)-aloft(b):y[0]-x[0])});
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

// ---- Since you left. The cursor moves only on first visit or an explicit acknowledgement.
const briefing=$('#briefing'), briefKey='ctc.briefing.v1';
let report, marker, firstVisit=false, localOnly=false, alertsUnavailable=false;
const briefNow=()=>Date.now()+skew;
const validDate=ms=>Number.isFinite(ms)&&Number.isFinite(new Date(ms).getTime());
function readMarker(){
 try{
  const v=JSON.parse(localStorage.getItem(briefKey));
  if(v?.origin===report.origin&&Number.isSafeInteger(v.seq)&&v.seq>=0&&validDate(v.at)&&Array.isArray(v.snoozed)){
   const snoozed=v.snoozed.filter(x=>Number.isSafeInteger(x?.seq)&&validDate(x.until)).slice(-64).map(({seq,until})=>({seq,until}));
   return {origin:v.origin,seq:v.seq,at:v.at,snoozed,notify:v.notify===true};
  }
 }catch{localOnly=true}
}
function saveMarker(){
 marker.snoozed=marker.snoozed.filter(x=>x.until>briefNow()).slice(-64);
 try{localStorage.setItem(briefKey,JSON.stringify(marker))}catch{localOnly=true}
}
const snoozed=seq=>marker.snoozed.find(x=>x.seq===seq&&x.until>briefNow());
const canAlert=()=>isSecureContext&&!alertsUnavailable&&typeof Notification==='function'&&typeof Notification.requestPermission==='function';
function takeBriefing(m){
 const b=m.briefing;if(!b)return;
 const reset=!report||report.origin!==b.origin||b.cursor<report.cursor, previous=report?.cursor;
 if(m.all||reset)report=b;
 else {
  // Ordinary updates carry just the new events. A heartbeat has no briefing at all.
  const events=report.events.filter(x=>x.seq>b.floor).concat(b.events.filter(x=>x.seq>previous));
  report={...report,...b,events};
 }
 if(reset){
  marker=readMarker();
  firstVisit=!marker||marker.seq>b.cursor;
  if(firstVisit){
   marker={origin:b.origin,seq:b.cursor,at:m.now,snoozed:[],notify:false};
   saveMarker();
  }
 }
 if(!reset&&!m.all&&document.hidden&&marker.notify&&canAlert()&&Notification.permission==='granted'&&
    report.active.some(x=>!x.sending&&x.seq>previous&&x.seq>marker.seq&&!snoozed(x.seq))){
  try{
   const note=new Notification('CTC',{body:'Something needs attention in the tower.',tag:'ctc-attention'});
   note.onclick=()=>{window.focus();choose({k:'home'});briefing.open=true;briefing.querySelector('summary').focus();note.close()};
  }catch{alertsUnavailable=true}
 }
}
addEventListener('storage',e=>{
 if(e.key!==briefKey||!report)return;
 const v=readMarker();if(v){marker=v;firstVisit=false;drawBriefing()}
});
const briefKind={question:'Question',permission:'Permission prompt',stuck:'Check failed',after:'Check failed after landing',
 deploy:'Deployment failed',revert:'Merge reverted',retry:'Repeated failures',bag:'Lost luggage (local changes or unused folders)',failure:'Shared failure',
 queue:'Shared queue',provider:'Provider incident',land:'Landed',stop:'Stopped'};
const briefAsk=x=>x.kind==='question'||x.kind==='permission';
const briefTime=(ms,withDate=false)=>!validDate(ms)?'':new Date(ms).toLocaleString([],{timeZone,...(withDate||calendar.format(ms)!==today?{month:'short',day:'numeric'}:{}),hour:'numeric',minute:'2-digit'});
const briefWeather=x=>x.w&&conditions().find(w=>w.id===x.w);
function briefLabel(x,summary=false){
 if(summary&&briefing.open&&x.kind==='bag')return 'Lost luggage';
 const w=briefWeather(x);
 if(w?.kind==='failure')return w.flights.length>1?'1 failure across '+many(w.flights.length,'flight')+(w.moreFlights?' or more':''):'1 failure across '+many(w.remaining,'change');
 if(w?.kind==='queue')return many(w.n,'run')+' sharing a queue';
 if(w?.kind==='provider')return w.provider+' incident';
 return briefKind[x.kind]+(x.pr?' · PR '+x.pr:'');
}
function briefRow(x,mode){
 const live=mode==='open'||mode==='more'||mode==='snoozed', w=briefWeather(x);
 let f=raw.get(x.f);
 if(!f&&x.kind==='land'&&x.f?.startsWith('pr:'))f=[...raw.values()].find(g=>g.after?.some(a=>'pr:'+a.repo+'#'+a.pr===x.f));
 const text=esc(live?briefLabel(x):briefKind[x.kind]);
 const tag=live?(mode==='snoozed'?'Until '+briefTime(snoozed(x.seq)?.until):x.seq>marker.seq?'New':''):briefTime(x.at);
 const sub=[f?.cs,w?.kind==='failure'?w.repo:'',tag].filter(Boolean).join(' · ');
 const body=text+(sub?'<small>'+esc(sub)+'</small>':'');
 let target='<span>'+body+'</span>';
 if(w)target=`<a href="#terminal" data-wshow="${esc(x.w)}">${body}</a>`;
 else if(f&&(by[f.id]||f.after||x.kind==='bag'&&hasLost(f)))target=`<button type="button" data-brief-flight="${esc(f.id)}">${body}</button>`;
 const job=x.run&&f?.after?.find(a=>a.pr===x.pr&&a.failures[x.job]?.run===x.run)?.failures[x.job];
 if(job&&job.retry?.state!=='passed')target+=afterLink(job,'Job');
 const action=mode==='snoozed'?'Resume':'Snooze 1h';
 return `<li data-item="${x.seq}" class="${live?briefAsk(x)?'brief-ask':'brief-warn':''}">${target}`+
  (live?`<button type="button" class="txt" data-snooze="${x.seq}" aria-label="${action} · ${text} ${esc(f?.cs||'')}">${action}</button>`:'')+'</li>';
}
function briefList(items,mode,title){
 if(!items.length)return '';
 const l='<ul>'+items.map(x=>briefRow(x,mode)).join('')+'</ul>';
 return title?`<details data-fold="${mode}"><summary>${esc(title)}</summary>${l}</details>`:l;
}
function briefAlerts(){
 const allowed=canAlert(), blocked=allowed&&Notification.permission==='denied';
 const on=allowed&&marker.notify&&Notification.permission==='granted';
 const hint=!isSecureContext?'Notifications need HTTPS or localhost.':!allowed?'Notifications aren’t available in this browser.':
  blocked?'Notifications are blocked in browser settings.':'Generic alerts for new issues while this tab is hidden. Keep it open. Mobile browsers may suspend it.';
 return `<details data-fold="alerts"><summary>Notifications · ${on?'On':'Off'}</summary><p>${hint}</p>`+
  (allowed&&!blocked?`<button type="button" class="txt" data-alert aria-pressed="${on}">${on?'Turn off':'Turn on'} notifications</button>`:'')+'</details>';
}
function drawBriefing(){
 briefing.hidden=!report||wall||sel.k!=='home';
 if(briefing.hidden)return;
 if(narrow()){if(briefing.parentElement!==turn.parentElement)turn.before(briefing)}
 else if(briefing.parentElement!==panel)panel.prepend(briefing);
 const latest=report.events.filter(x=>x.seq>marker.seq).reverse();
 const active=report.active.filter(x=>!x.sending), asleep=active.filter(x=>snoozed(x.seq)), open=active.filter(x=>!snoozed(x.seq));
 const qs=open.filter(x=>x.kind==='question').length, prompts=open.filter(x=>x.kind==='permission').length, warnings=open.filter(x=>!briefAsk(x));
 const done=latest.filter(x=>x.kind==='land'||x.kind==='stop'), landed=done.filter(x=>x.kind==='land').length;
 const ended=latest.filter(x=>x.opened), closed=ended.filter(x=>x.kind!=='grouped'), answered=closed.filter(x=>x.kind==='question').length;
 const permissions=closed.filter(x=>x.kind==='permission').length, cleared=closed.length-answered-permissions;
 const known=new Set([...report.active.map(x=>x.seq),...report.events.filter(x=>x.opened).map(x=>x.opened)]);
 const missing=report.partial?[]:latest.filter(x=>!x.opened&&x.kind!=='land'&&x.kind!=='stop'&&!known.has(x.seq));
 const resolved=[answered&&many(answered,'question')+' closed',permissions&&many(permissions,'permission prompt')+' closed',cleared&&many(cleared,'warning')+' resolved'].filter(Boolean).join(' · ');
 const arrivals=[landed&&landed+' landed',done.length>landed&&(done.length-landed)+' stopped'].filter(Boolean).join(' · ');
 const pattern=warnings.find(x=>x.kind==='failure'), others=warnings.filter(x=>x!==pattern);
 const actions=[qs&&many(qs,'question')+' open',prompts&&many(prompts,'permission prompt')+' open',pattern&&briefLabel(pattern),
  others.length===1?briefLabel(others[0],true):others.length&&many(others.length,pattern||qs||prompts?'other issue':'open issue')].filter(Boolean);
 const counts=[...actions,asleep.length&&asleep.length+' snoozed',resolved,arrivals,missing.length&&missing.length+' unconfirmed'].filter(Boolean);
 const gap=marker.seq<report.floor||report.partial;
 const limited=!linked||report.events.some(x=>briefAsk(x)&&!x.opened&&!known.has(x.seq))||
  side.machines.some(m=>!m.heard||m.quiet||!m.ok||m.cant?.length)||!side.github.ok||
  CREW&&(!CREW.ready||!CREW.ok||CREW.low||CREW.filling||CREW.providers?.some(p=>!p.ok));
 const summary=briefing.querySelector('summary');
 summary.querySelector('.brief-time').textContent=!linked?'Reconnecting':firstVisit?'First visit':briefTime(marker.at);
 summary.querySelector('.brief-count').textContent=[counts.join(' · ')||(!limited&&!gap?'No open issues or new changes reported.':''),
  gap&&'Partial history',limited&&'Partial coverage'].filter(Boolean).join(' · ');
 if(!briefing.open)return;
 const body=briefing.querySelector('.brief-body'), html=
  (firstVisit?'<p>Showing current issues. Changes start with this visit.</p>':'')+
  (!linked?'<p>Showing the last update from the tower.</p>':'')+
  (linked&&limited?'<p>Some reports are missing or out of date. Check Machines and Terminal.</p>':'')+
  (gap?'<p>Only part of this activity fits in the briefing.</p>':'')+
  briefList(open.slice(0,4),'open')+briefList(open.slice(4),'more',open.length-4+' more open')+
  briefList(asleep,'snoozed',asleep.length+' snoozed')+
  briefList(closed,'resolved',resolved)+briefList(done,'done',arrivals)+briefList(missing,'unknown','No current report for '+missing.length)+
  '<div class="brief-actions"><button type="button" class="sec" data-seen'+(linked?'':' disabled')+'>Mark seen</button>'+
  '<span role="status">'+(!firstVisit&&!latest.length?(limited||gap?'Seen on this browser':'Caught up'):'On this browser')+'</span></div>'+
  (localOnly?'<p>Browser storage unavailable. Settings last for this tab only.</p>':'')+briefAlerts();
 if(html===body.h)return;
 const folds=[...body.querySelectorAll('details[open]')].map(d=>d.dataset.fold), focus=document.activeElement;
 const row=focus.closest('[data-item]'), fold=focus.closest('[data-fold]');
 body.innerHTML=body.h=html;
 for(const id of folds){const d=body.querySelector('[data-fold="'+id+'"]');if(d)d.open=true}
 if(focus.isConnected)return;
 const next=row?'[data-item="'+row.dataset.item+'"] '+(focus.hasAttribute('data-snooze')?'[data-snooze]':focus.hasAttribute('target')?'[target]':':first-child'):
  focus.hasAttribute('data-alert')?'[data-alert]':fold?'[data-fold="'+fold.dataset.fold+'"] summary':'[data-seen]';
 const match=body.querySelector(next);
 (match?.offsetWidth?match:summary).focus({preventScroll:true});
}
briefing.addEventListener('toggle',drawBriefing);
briefing.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.hasAttribute('data-brief-flight')){
  const id=b.dataset.briefFlight;
  choose({k:'flight',id,fromBriefing:true});
  const card=panel.querySelector('.ask');
  if(card){card.tabIndex=-1;card.focus({preventScroll:true});card.scrollIntoView({block:'center'})}
  return;
 }
 if(b.hasAttribute('data-seen')){
  marker.seq=report.cursor;marker.at=briefNow();firstVisit=false;
 }else if(b.dataset.snooze){
  const seq=+b.dataset.snooze;
  if(snoozed(seq))marker.snoozed=marker.snoozed.filter(x=>x.seq!==seq);
  else marker.snoozed.push({seq,until:briefNow()+36e5});
 }else if(b.hasAttribute('data-alert')){
  const origin=marker.origin;
  let allow=false;
  try{allow=b.getAttribute('aria-pressed')!=='true'&&(Notification.permission==='granted'||await Notification.requestPermission()==='granted')}
  catch{alertsUnavailable=true}
  if(origin!==marker.origin)return;
  marker.notify=allow;
 }else return;
 saveMarker();drawBriefing();
});
briefing.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&briefing.open){briefing.open=false;briefing.querySelector('summary').focus();e.stopPropagation()}
});

// ---- radio: browser-native audio for verified official Emergent.FM live stations. Nothing is fetched until Play.
function radio(){
 const box=$('#radio'),toggle=$('#radio-toggle'),panel=$('#radio-panel'),play=$('#radio-play'),volume=$('#radio-volume'),level=$('#radio-level'),status=$('#radio-status'),closeButton=$('#radio-close'),mute=$('#radio-mute'),preset=$('#radio-preset'),stationEl=$('#radio-station'),noteEl=$('#radio-note'),meter=$('#radio-meter'),slots=$('#radio-stations'),actionPath=$('#radio-action'),playLabel=play&&play.querySelector('span'),waves=$('#radio-waves'),hint=$('#radio-hint');
 if(!box||!toggle||!panel||!play||!volume||!status||!slots)return;
 const STATIONS=Object.freeze([
  Object.freeze({id:'lofi',name:'Lo-fi hip hop',note:'Warm keys and laid-back beats.',url:'https://stream.emergent.fm/stream'}),
  Object.freeze({id:'chillhop',name:'Chillhop',note:'Jazz textures and an easy groove.',url:'https://stream.emergent.fm/chillhop'}),
  Object.freeze({id:'chillstep',name:'Chillstep and downtempo',note:'Slow electronic rhythms.',url:'https://stream.emergent.fm/chillstep'}),
  Object.freeze({id:'ambient',name:'Ambient',note:'Open space and long, quiet tones.',url:'https://stream.emergent.fm/ambient'}),
  Object.freeze({id:'piano',name:'Neoclassical piano',note:'Instrumental piano for focused work.',url:'https://stream.emergent.fm/piano'}),
  Object.freeze({id:'christmas',name:'Christmas lo-fi',note:'Seasonal lo-fi beats.',url:'https://stream.emergent.fm/christmas'})
 ]);
 const SAVED='ctc.radio.v1',LEGACY_VOLUME='ctc.radio.volume',WAIT=20000;
 const PATHS={Play:'M3 2Q3 0 5 1L15 7Q16 8 15 9L5 15Q3 16 3 14Z',Stop:'M2 2H14V14H2Z',Retry:'M2 8A6 6 0 1 0 4 3.5L2 1.5V7H7.5L5.5 5A4 4 0 1 1 4 8Z'};
 const SPECTRUM=[2,3,4,7,6,4,5,7,9,6,5,3,4,5,3,2,3,4,6,4,3,2,4,5,4,3,4,7,8,6,5,4,2,3,4,6,5,3,2,4,6,8,7,5,4,6,5,3,2,4,3,2];
 const pad2=n=>String(n).padStart(2,'0');
 const clampVol=v=>{const n=Number(v);return Number.isFinite(n)?Math.max(0,Math.min(100,Math.round(n))):null};
 const validVol=v=>{if(typeof v==='number')return Number.isFinite(v)&&v>=0&&v<=100?Math.round(v):null;if(typeof v==='string'&&v.trim()!==''){const n=Number(v);return Number.isFinite(n)&&n>=0&&n<=100?Math.round(n):null}return null};
 let audio=null,attempt=0,index=0,unmuted=30,pending=false,playing=false,connected=false,waiting=false,errorMsg='',deadline;
 const readSaved=()=>{
  let loaded=false;
  try{
   const raw=localStorage.getItem(SAVED);
   if(raw){
    const s=JSON.parse(raw);
    if(s&&typeof s==='object'){
     const found=typeof s.station==='string'?STATIONS.findIndex(x=>x.id===s.station):-1;
     if(found>=0)index=found;
     const v=validVol(s.volume);
     if(v!==null)volume.value=String(v);
     const u=validVol(s.unmuted);
     if(u!==null&&u>0)unmuted=u;
     else if(v!==null&&v>0)unmuted=v;
     loaded=true;
    }
   }
  }catch{}
  if(!loaded){
   try{
    const legacy=localStorage.getItem(LEGACY_VOLUME),v=validVol(legacy);
    if(v!==null){volume.value=String(v);if(v>0)unmuted=v}
   }catch{}
  }
 };
 const save=()=>{
  const v=clampVol(volume.value)??30;
  try{localStorage.setItem(SAVED,JSON.stringify({station:STATIONS[index].id,volume:v,unmuted}))}catch{}
 };
 readSaved();
 slots.innerHTML=STATIONS.map((s,i)=>`<label><input type="radio" name="radio-station" value="${esc(s.id)}"${i===index?' checked':''}><span class="radio-num" aria-hidden="true">${pad2(i+1)}</span><span class="radio-ch-name">${esc(s.name)}</span><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="m3 9 4 4 8-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></label>`).join('');
 if(meter)meter.innerHTML=SPECTRUM.map((h,i)=>`<i style="--peak:${h*4-1}px;--phase:-${(i*97)%1700}ms"></i>`).join('');
 const paintVolume=()=>{
  const n=clampVol(volume.value)??30;
  if(n>0)unmuted=n;
  volume.style.setProperty('--level',n+'%');
  volume.setAttribute('aria-valuetext',n+'%');
  if(level)level.textContent=n+'%';
  if(mute){
   const label=n?'Mute':'Unmute';
   mute.title=label;mute.setAttribute('aria-label',label);mute.setAttribute('aria-pressed',String(n===0));
  }
  if(waves)waves.setAttribute('d',n?(n>50?'M17 4Q24 11 17 18 ':'')+'M14.5 7Q18.5 11 14.5 15':'M15 9l5 5m0-5-5 5');
 };
 const paint=()=>{
  const station=STATIONS[index];
  const state=pending?'loading':playing?'playing':errorMsg?'error':'idle';
  const statusWord=pending?'Connecting…':playing?(waiting?'Buffering…':'Playing'):errorMsg?'Offline':'Stopped';
  const action=pending||playing?'Stop':errorMsg?'Retry':'Play';
  const note=pending?(waiting?'Still connecting…':'Tuning in…'):playing?(waiting?'Buffering…':station.note):errorMsg||station.note;
  box.dataset.state=state;
  if(playing&&waiting)box.dataset.buffering='true';else delete box.dataset.buffering;
  toggle.setAttribute('aria-expanded',String(!panel.hidden));
  const desc=`Emergent.FM radio · ${station.name} · ${statusWord}`;
  toggle.setAttribute('aria-label',desc);
  toggle.title=`Radio · ${station.name} · ${statusWord}`;
  if(preset)preset.textContent='Station '+pad2(index+1);
  if(stationEl)stationEl.textContent=station.name;
  status.textContent=statusWord;
  if(noteEl)noteEl.textContent=note;
  if(actionPath)actionPath.setAttribute('d',PATHS[action]);
  if(playLabel)playLabel.textContent=action;else play.textContent=action;
  if(hint)hint.textContent='↑ ↓ Select · Enter to '+action.toLowerCase();
  const checked=slots.querySelector(`input[value="${station.id}"]`);
  if(checked&&!checked.checked)checked.checked=true;
 };
 const clearDeadline=()=>{clearTimeout(deadline);deadline=undefined};
 const unload=()=>{
  const had=pending||playing;
  attempt++;clearDeadline();pending=playing=connected=waiting=false;
  if(!audio||(!had&&!audio.src))return;
  try{
   audio.pause();
   if(audio.removeAttribute)audio.removeAttribute('src');else audio.src='';
   audio.load();
  }catch{}
 };
 const stop=(msg='')=>{unload();errorMsg=msg;paint()};
 const arm=(own,delay)=>{
  clearDeadline();
  deadline=setTimeout(()=>{
   deadline=undefined;
   if(own===attempt&&(pending||waiting))stop(pending?'Connection timed out. Retry or pick another station.':'Buffering timed out. Retry or pick another station.');
  },delay);
 };
 const ensureAudio=()=>{
  if(audio)return audio;
  const a=audio=new Audio();
  a.preload='none';
  for(const kind of ['playing','waiting','stalled','error','ended','pause'])a.addEventListener(kind,()=>{
   if(a!==audio||!(pending||playing))return;
   if(kind==='playing'){
    pending=false;playing=connected=true;waiting=false;errorMsg='';clearDeadline();paint();
   }else if(kind==='waiting'||kind==='stalled'){
    if(waiting)return;
    waiting=true;paint();if(!deadline)arm(attempt,WAIT);
   }else if(kind==='pause'){
    if(!a.ended&&a.paused&&playing)stop();
   }else if(kind==='error'){
    stop(connected?'Stream stopped. Retry or pick another station.':'Can’t connect. Retry or pick another station.');
   }else if(kind==='ended'){
    stop('Stream ended. Retry or pick another station.');
   }
  });
  return a;
 };
 const start=()=>{
  const station=STATIONS[index];
  if(!station)return;
  unload();
  errorMsg='';
  if(typeof navigator!=='undefined'&&navigator.onLine===false){errorMsg='You’re offline. Retry or pick another station.';paint();return}
  const own=attempt;
  pending=true;connected=false;waiting=false;paint();
  arm(own,WAIT);
  try{
   const a=ensureAudio(),n=clampVol(volume.value)??30;
   try{a.volume=n/100}catch{try{a.volume=0.3}catch{}}
   a.src=station.url;
   const p=a.play();
   if(p&&p.catch)p.catch(()=>{if(own===attempt&&(pending||playing))stop('Couldn’t start playback. Retry or pick another station.')});
  }catch{stop('Couldn’t start playback. Retry or pick another station.')}
 };
 const fitPanel=()=>{
  const h=document.querySelector('header')?.getBoundingClientRect().bottom||62;
  panel.style.maxHeight=Math.max(180,innerHeight-h-18)+'px';
 };
 const setOpen=(open,focus=true)=>{
  panel.hidden=!open;paint();
  if(open){
   fitPanel();panel.scrollTop=0;
   if(focus)play.focus({preventScroll:true});
  }else if(focus)toggle.focus({preventScroll:true});
 };
 toggle.addEventListener('click',()=>setOpen(panel.hidden));
 if(closeButton)closeButton.addEventListener('click',()=>setOpen(false,true));
 play.addEventListener('click',()=>{if(pending||playing)stop();else start()});
 const selectStation=nextIndex=>{
  if(!STATIONS[nextIndex]||nextIndex===index)return;
  const active=pending||playing;
  index=nextIndex;save();
  if(active)start();else{errorMsg='';paint()}
 };
 slots.addEventListener('change',e=>{
  const next=STATIONS.findIndex(s=>s.id===e.target.value);
  if(next>=0)selectStation(next);
 });
 slots.addEventListener('keydown',e=>{
  if(e.key==='Enter'){e.preventDefault();if(!e.repeat)play.click();return}
  if(e.key==='Home'||e.key==='End'){
   e.preventDefault();
   const inputs=slots.querySelectorAll('input[type="radio"]');
   const dest=inputs[e.key==='Home'?0:inputs.length-1];
   if(dest){dest.focus();dest.click()}
  }
 });
 const levelChanged=()=>{
  const n=clampVol(volume.value)??0;
  volume.value=String(n);
  if(audio)try{audio.volume=n/100}catch{}
  paintVolume();save();
 };
 volume.addEventListener('input',levelChanged);
 volume.addEventListener('change',levelChanged);
 if(mute)mute.addEventListener('click',()=>{
  const n=clampVol(volume.value)??0;
  volume.value=String(n>0?0:unmuted||30);
  levelChanged();
 });
 document.addEventListener('pointerdown',e=>{if(!panel.hidden&&!box.contains(e.target))setOpen(false,false)});
 document.addEventListener('focusin',e=>{if(!panel.hidden&&!box.contains(e.target))setOpen(false,false)});
 document.addEventListener('keydown',e=>{if(!panel.hidden&&e.key==='Escape'){e.preventDefault();e.stopPropagation();setOpen(false,true)}},true);
 addEventListener('resize',()=>{if(!panel.hidden)fitPanel()});
 addEventListener('pagehide',()=>{if(pending||playing||audio)stop()});
 addEventListener('offline',()=>{if(pending||playing)stop('You’re offline. Retry or pick another station.')});
 paintVolume();paint();
}
// ---- live
function take(m){
 skew=m.now-Date.now();if('may' in m)may=m.may;if(m.v){if(!seen)seen=m.v;else if(seen!==m.v&&![...cards.values()].some(c=>c.busy||c.querySelector('input:checked')||c.querySelector('textarea')?.value))return void location.reload()}if(m.all)raw.clear();for(const f of m.flights||[])raw.set(f.id,f);for(const k of m.gone||[])raw.delete(k);
 if(m.refresh?.since&&m.refresh.since!==side.refresh?.since)refreshError='';
 if(m.machines)side={refresh:m.refresh,machines:m.machines,fuel:m.fuel||[],dark:m.dark||[],copy:m.copy,github:m.github};const snapshot=!linked||m.all;linked=true;ready=true;if(m.clashes)CLASH=m.clashes;if('crew' in m)CREW=m.crew;if(snapshot||m.flights||m.gone)load();else if(m.clashes)regroup();
 if(m.flights)reconcileCleanup(m.flights);
 takeBriefing(m);
 if(!snapshot&&m.flights)touchdown();
 tick(0,snapshot?'jump':true);
}
function load(){
 t=at(Date.now()+skew);today=calendar.format(instant(t));
 F=[...raw.values()].map(flightTimes).filter(f=>{P[f.p]={n:nm(f.p),c:f.c};const s=f.ph.at(-1);return up(s)||isToday(s[0])});by=Object.fromEntries(F.map(f=>[f.id,f]));
 if(sel.k==='project'&&!P[sel.id])P[sel.id]={n:nm(sel.id),c:'#9fb0c3'};
 regroup();
}
let es,lost;function connect(){es=new EventSource('live');es.onmessage=e=>{clearTimeout(lost);lost=setTimeout(drop,25e3);take(JSON.parse(e.data))};es.onerror=()=>{drop();if(es.readyState===2)setTimeout(connect,4000)}}
const drop=()=>{if(linked||!ready){linked=false;tick(0,true)}};

// ---- time
function tick(dt,force){
 if(force==='jump'||view!=='tower'||calm.matches||!linked)pulse.k=99;
 const second=Math.floor(instant(t)/1000),e=$('#clock');
 if(e.h!==second||force){
  e.h=second;
  const [m,z]=clock(t).split(' '),cell=x=>x.replace(/\d/g,'<i>$&</i>');
  e.innerHTML=`${cell(m)}<small aria-hidden="true">:${cell(String(second%60).padStart(2,'0'))}</small>\u00a0${z}`;
 }
 const s=Math.floor(t)+F.map(f=>f.id+phase(f)[1]+phase(f)[2]+f.stale+f.due+f.cs+(f.links||[]).length+JSON.stringify([f.airspeed??null,f.linesChanged??null,f.speedReason??null,f.speedBasis??null])+(f.help||0)+(f.ask?f.ask.id+JSON.stringify(f.ask.sent||0):'')).join()+JSON.stringify([sel,CLASH,markErr,boardAll,linked,narrow(),room(),side.machines.map(m=>[m.heard>0,m.quiet,m.ok,m.cant]),side.github.ok,side.fuel,side.dark,side.copy,side.refresh,view==='terminal'?CREW:[worries(),!CREW,sel.k==='flight'&&serving(sel.id)]]);
 const redraw=s!==sig||force,now=instant(t),read=redraw||now>=airDue;
 if(read)readAirspeeds(now);
 if(redraw){sig=s;head();gauges();const grew=key();if(grew&&view==='tower'&&innerWidth>1120)layout();crew(force==='jump');tags();if(view==='board')drawBoard();badge();if(view==='terminal')drawTerminal();drawPanel()}
 if(read)paintAirspeeds();
 if(view==='tower')move(dt);
}
function changeZone(value){
 setZone(value);load();tick(0,true);
}
zonePicker.onchange=()=>{
 const zone=zonePicker.value;
 try{if(zone)localStorage.setItem(zoneKey,zone);else localStorage.removeItem(zoneKey)}catch{}
 changeZone(zone);
};
zonePicker.onkeydown=e=>{if(e.key==='Escape')e.stopPropagation()};
addEventListener('storage',e=>{if(e.key===zoneKey||e.key===null)changeZone(readZone())});
let last=0;
function frame(n){const gap=(n-last)/1000||0,dt=Math.min(.1,gap);last=n;const prev=Math.floor(t);t=at(Date.now()+skew);requestAnimationFrame(frame);
 if(Math.floor(t)!==prev){
  const changed=!zonePicker.value&&deviceZone()!==timeZone;
  if(changed)setZone('');
  if(changed||calendar.format(instant(t))!==today)load();
 }
 tick(dt,gap>300?'jump':false);if(moving.size)flutter(n)}
function choose(s){const fromBriefing=sel.fromBriefing;sel=s;markErr='';if(view!=='tower'){location.hash='tower';show('tower')}if(document.activeElement&&panel.contains(document.activeElement))document.activeElement.blur();tick(0,true);const h=panel.querySelector('h2.big');if(h)h.focus({preventScroll:true});
 if(s.k==='home'&&fromBriefing){briefing.querySelector('summary').focus();briefing.scrollIntoView({block:'start'});return}
 const b=panel.getBoundingClientRect(),behavior=calm.matches?'auto':'smooth';if(s.k!=='home'&&(b.top>innerHeight*.6||b.top<-40))panel.scrollIntoView({behavior,block:'start'});else if(!narrow()&&scrollY)scrollTo({top:0,behavior});else if(s.k==='home'&&narrow()&&$('#radar').getBoundingClientRect().top<0)$('#radar').scrollIntoView({behavior,block:'start'})}

// ---- wiring
document.addEventListener('click',e=>{const q=s=>e.target.closest(s);let b;
 if(q('[data-refresh]'))return void refreshUsage();
 if(b=q('button[data-cleanup]'))return void sendCleanup(b.dataset.cleanup);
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
window.tower={get turning(){return moving.size},choose,take,get t(){return t},get side(){return side},get sel(){return sel},get F(){return F},phase,planes:()=>Object.values(pl).filter(o=>!o.gone&&!o.out).map(o=>({id:o.f.id,x:o.x,y:o.y,r:o.r,g:o.g,ang:o.ang,off:wrap(o.ang-Math.atan2(o.y-cy,o.x-cx)-Math.PI/2),down:o.wait===0,name:o.la>.5&&!o.tx?o.lb:null,cs:o.f.cs})),get size(){return size},get landed(){return pulse.k<3.2?down:null},get sweep(){return sweep},overlaps(){const a=tower.planes().filter(p=>!p.down),r=[];a.forEach((p,i)=>a.slice(i+1).forEach(q=>{if(Math.hypot(p.x-q.x,p.y-q.y)<19*size)r.push(p.id+' / '+q.id)}));return r}};
wall=location.hash==='#wall';document.documentElement.classList.toggle('wall',wall);$('#full').setAttribute('aria-pressed',String(wall));show(spot());radio();connect();requestAnimationFrame(n=>{last=n;frame(n)});
