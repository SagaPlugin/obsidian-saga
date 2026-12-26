/* eslint-disable */
// Village forms as composition strategies inside the shared phases, not separate generators: how streets are laid
// (a linear village's two long arms, a planned village's straight axis), the central place a green or market village
// is built round, the satellite hamlets of a dispersed settlement or a large nucleus, and how holdings are laid along
// them (a planned village's even rows). Draws from the phase streams it is called in (`compose`, `access`).
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['forms'] = initialise;

  // How a form lays its streets (`P.streets`, read by planStreets) and its lots (`P.style`, read by fillFrontage).
  V.formPlan = function (composition, demand) {
    const form = composition.form, dense = composition.core === 'dense', near = composition.compactness ?? 'balanced', age = composition.age ?? 'established';
    // A planned village's plots repeat one module: its frontage by how close and how long settled the village is and by
    // its trade (miners' and craftsmen's rows are narrow), its depth from the street to the back lane.
    const module = { open: 25, balanced: 20.5, compact: 17 }[near] * { young: 1.18, established: 1, old: .84 }[age] * ({ mining: .78, trade: .86, fishing: .86 }[composition.livelihood] ?? 1) * (dense ? .82 : 1);
    const pitch = { open: 62, balanced: 54, compact: 47 }[near] - (dense ? 5 : 0);
    const streets = form === 'linear' ? { wanted: 2, widen: false, length: dense ? Math.max(110, Math.min(420, demand.households * 2.9)) : Math.max(160, Math.min(650, demand.households * 5.5)) }
      : form === 'planned' ? { wanted: 2, widen: false, axis: V.planPlannedAxis } : form === 'dispersed' ? { wanted: 2, widen: false } : {};
    return { streets, style: form === 'planned' ? { regular: true, module, pitch, depth: pitch - 7 } : { regular: false }, branches: form === 'clustered', wedge: form === 'clustered' };
  };

  // Survey a route between actual street contacts. The guide preserves approach
  // direction and makes a gradual arrival at the receiving street; terrain routing
  // still owns the final line and can depart from the guide around an obstruction.
  function survey(P,a,b,options={}) {
    const distance=Math.hypot(b[0]-a[0],b[1]-a[1]);if(distance<8)return null;
    const marks=[a,...(options.via??[]),b],guide=[];
    for(let j=0;j+1<marks.length;j++){
      const p=marks[j],q=marks[j+1],prior=marks[j-1]??p,next=marks[j+2]??q,len=Math.hypot(q[0]-p[0],q[1]-p[1]),unit=v=>{const n=Math.hypot(...v)||1;return v.map(x=>x/n);};
      const t=j===0&&options.leave?options.leave:unit([q[0]-prior[0],q[1]-prior[1]]),u=j===marks.length-2&&options.arrive?options.arrive:unit([next[0]-p[0],next[1]-p[1]]),handle=Math.min(170,len*.32);
      const c=[p[0]+t[0]*handle,p[1]+t[1]*handle],d=[q[0]-u[0]*handle,q[1]-u[1]*handle];
      for(let k=j?1:0,n=Math.max(4,Math.ceil(len/22));k<=n;k++){const f=k/n,g=1-f;guide.push([g*g*g*p[0]+3*g*g*f*c[0]+3*g*f*f*d[0]+f*f*f*q[0],g*g*g*p[1]+3*g*g*f*c[1]+3*g*f*f*d[1]+f*f*f*q[1]]);}
    }
    const made=P.router.route(a,b,{guide,most:Math.max(500,distance*7),junction:!!options.junction});
    if(!made||made.points.length<2||V.line(made.points).length>V.line(guide).length*1.65||!V.fordableLine(P.site.F,made.points))return null;
    return made.points;
  }

  // A Village owns the dry network BETWEEN its frame contacts and real bridges.
  // Plan usable neighbourhood streets first, then join each approach/component at
  // its best local street contact. Inherited interior vertices never form a hub.
  V.planVillageNetwork = function(P) {
    if(['linear','planned'].includes(P.composition.form))return false;
    const occ=P.occ.slice(),owner=P.owner.slice(),seq=P.seq;
    try{return surveyNetwork(P);}
    catch(error){
      // A cramped frame or bench can leave the survey no way to join every approach. The approaches then keep their
      // Region alignment and the village grows along them, as linear and planned ones do, instead of being refused.
      if(!/^Village access:/.test(error.message)||!P.site.F.roads.length)throw error;
      P.occ.set(occ);P.owner.set(owner);Object.assign(P,{seq,routes:[],fronts:[],places:undefined,router:null,hub:null,joined:false,networkPrepared:false});
      P.notes.push('The approaches keep their Region alignment through the village: no separate street network could join them all on this ground.');
      return false;
    }
  };
  function surveyNetwork(P) {
    const {site,core}=P,F=site.F,centre=[core.x,core.y],distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]),radius=Math.max(65,Math.min(Math.min(F.W,F.H)*.36,P.demand.coreRadius*.72)),dense=P.composition.core==='dense';
    // A sole already winding approach is an existing useful survey, with no
    // inherited junction star to undo. Let the established terrain-led growth
    // continue from it (notably work settlements on a bent upland approach).
    if(!dense&&F.roads.length===1&&F.roads[0].entrances.length===1){const r=F.roads[0],L=V.line(r.points),a=r.points[0],b=r.points.at(-1);
      if(r.points.some(p=>GM.ptSeg(...p,...a,...b).d>Math.max(35,L.length*.025)))return false;
    }
    P.router=V.router(site,P.occ,P.holdings);
    for(const part of V.inheritedAccess(F,site.G))V.addRoute(P,{class:'road',...part,origin:'inherited',protected:true});
    const dryReach=V.reachable({...site,F:{...F,roads:[]}},core);
    const usable=p=>{const i=site.at(...p);return p[0]>22&&p[1]>22&&p[0]<F.W-22&&p[1]<F.H-22&&i>=0&&dryReach[i]&&site.open(i)&&!site.G.wet[i]&&!site.river[i]&&P.occ[i]===0;};
    // Terrain benches around the assessed nucleus are development destinations.
    // The two ends and the intervening bench leave useful central ground beside
    // the street; they are not slots on a repeated road loop.
    const candidates=[];
    for(const c of core.candidates){const dx=c.x-core.x,dy=c.y-core.y,len=Math.hypot(dx,dy);if(len<15)continue;
      const scale=core.candidates.length>22?Math.min(radius/100,radius*1.2/len):radius/100,p=[core.x+dx*scale,core.y+dy*scale];if(!usable(p))continue;
      const i=site.at(...p);candidates.push({p,score:c.score-site.slope[i]*.5});
    }
    // Edge-framed/constrained nuclei can have too few of the original candidates.
    for(let k=0;candidates.length<4&&k<12;k++){const a=k*Math.PI/6,p=[core.x+Math.cos(a)*radius,core.y+Math.sin(a)*radius];if(usable(p))candidates.push({p,score:core.score-site.slope[site.at(...p)]*.5});}
    // An explicit dense nucleus needs access through its interior as well as
    // along its outer frontage. Natural keeps the existing survey candidates.
    if(dense)for(const r of [.35,.7])for(let k=0;k<8;k++){const a=k*Math.PI/4,p=[core.x+Math.cos(a)*radius*r,core.y+Math.sin(a)*radius*r];if(usable(p))candidates.push({p,score:core.score-site.slope[site.at(...p)]*.5});}
    if(core.candidates.length>22)for(const r of [30,55,85])for(let k=0;k<16;k++){const a=k*Math.PI/8,p=[core.x+Math.cos(a)*r,core.y+Math.sin(a)*r];if(usable(p))candidates.push({p,score:core.score-site.slope[site.at(...p)]*.5});}
    const pairs=[];
    for(let i=0;i<candidates.length;i++)for(let j=i+1;j<candidates.length;j++){
      const a=candidates[i],b=candidates[j],span=distance(a.p,b.p),score=span+18*(a.score+b.score);
      if(span>=(core.candidates.length>22?30:70))pairs.push({a,b,score});
    }
    pairs.sort((a,b)=>b.score-a.score);let spine=null;
    for(const pair of pairs.slice(0,12)){
      const A=pair.a.p,B=pair.b.p,via=candidates.filter(c=>c!==pair.a&&c!==pair.b&&GM.ptSeg(...c.p,...A,...B).d>Math.min(60,radius*.55)&&distance(A,c.p)+distance(c.p,B)<distance(A,B)*1.65)
        .sort((a,b)=>(b.score-distance(b.p,centre)*.015)-(a.score-distance(a.p,centre)*.015))[0];
      let points=survey(P,A,B,{via:via?[via.p]:[]});
      if(!points||V.runsAlong(points,'street',P.routes))points=P.router.route(A,B,{most:distance(A,B)*7})?.points;
      if(points&&!V.runsAlong(points,'street',P.routes)){spine=points;break;}
    }
    if(!spine)throw new Error('Village access: no dry local spine can serve the nucleus.');
    const main=V.addRoute(P,{class:'street',points:spine,origin:'local',coreLane:true}),spineLine=V.line(spine),at=spineLine.nearest(...centre);
    V.addFront(P,main,spine,[-1,1],6);P.hub=[at.x,at.y];P.networkPrepared=true;
    // Additional neighbourhoods attach to different portions of the spine. Their
    // ground, demand and available separation decide which connections are useful.
    const ordinary=P.composition.form==='dispersed'?0:Math.min(6,P.demand.households>=140?2+Math.floor(P.demand.households/300):P.demand.households>=45?1:0);
    const extensions=dense?Math.min(8,Math.max(2,Math.ceil(P.demand.households*(P.composition.form==='dispersed'?.4:1)/32))):site.reliefStrength>.35&&P.demand.households>=45?Math.max(ordinary,Math.min(6,2+Math.floor(P.demand.households/100))):ordinary,heads=[];
    for(let n=0;n<extensions;n++){
      const ranked=candidates.map(c=>({...c,near:P.routes.filter(r=>r.class==='street').map(r=>({r,q:V.line(r.points).nearest(...c.p)})).sort((a,b)=>a.q.d-b.q.d)[0]}))
        .filter(c=>c.near.q.d>(dense?35:55)&&c.near.q.d<radius*2&&!heads.some(p=>distance(p,c.p)<(dense?55:80))).sort((a,b)=>(b.near.q.d+b.score*12)-(a.near.q.d+a.score*12));
      for(const c of ranked){const q=c.near.q,to=[q.x,q.y],L=V.line(c.near.r.points),p=L.at(q.s),side=(c.p[0]-p.x)*(-p.ty)+(c.p[1]-p.y)*p.tx>0?1:-1;
        const points=survey(P,c.p,to,{arrive:[p.ty*side,-p.tx*side]});if(!points||V.runsAlong(points,'lane',P.routes))continue;
        const r=V.addRoute(P,{class:'lane',points,origin:'local',coreLane:true});V.addFront(P,r,points,[-1,1],5);heads.push(c.p);break;
      }
    }
    if(P.composition.form==='green')V.planPlace(P,'green',Math.max(.6,Math.min(3,.4+P.demand.households*.012)));
    // Every protected component must reach the connected local network. Existing
    // bridge pieces join banks; the dry router never invents a crossing to reach it.
    const contacts=(r)=>{const L=V.line(r.points),step=r.protected?24:38,samples=Array.from({length:Math.max(2,Math.ceil(L.length/step)+1)},(_,j)=>L.length*j/Math.max(1,Math.ceil(L.length/step))),out=[];
      const take=ss=>{for(const s of ss){const p=L.at(s),point=[p.x,p.y],i=site.at(...point);if(Math.min(point[0],point[1],F.W-point[0],F.H-point[1])<18||i<0||!site.open(i)||site.G.wet[i]||site.river[i]||!V.waterClear(F,point,point,true,1))continue;
        out.push({p:point,t:[p.tx,p.ty],end:s<.01?-1:s>L.length-.01?1:0,r});}};
      take(r.protected?[0,L.length]:samples);
      // A retained unsafe span can cover an entire approach. Its ends may be
      // sheer ground / the frame edge while a dry bench halfway along is usable.
      // Join that real bench without moving or shortening the inherited road.
      if(r.protected&&!out.length)take(samples.slice(1,-1));return out;};
    const connectionLimit=P.routes.length+16;let previousParts=Infinity,connected=false;
    for(let step=0;step<connectionLimit;step++){
      const graph=V.routeGraph(P.routes,F),parent=new Map(graph.nodes.map(n=>[n.id,n.id])),find=k=>{while(parent.get(k)!==k)k=parent.get(k);return k;};for(const s of graph.sections)parent.set(find(s.a),find(s.b));
      const root=find(graph.sections.find(s=>s.plans.has(main.seq)).a),components=new Map();
      for(const r of P.routes){const section=graph.sections.find(s=>s.plans.has(r.seq));if(!section)continue;const key=find(section.a);if(!components.has(key))components.set(key,[]);components.get(key).push(r);}
      if(components.size===1){connected=true;break;}
      if(components.size>=previousParts)throw new Error('Village access: an approach join made no network progress. No map was changed.');
      previousParts=components.size;
      const joined=components.get(root).flatMap(contacts),proposals=[];
      for(const [id,routes]of components){if(id===root)continue;for(const a of routes.flatMap(contacts))for(const b of joined){const d=distance(a.p,b.p);if(d<8)continue;proposals.push({a,b,d,score:d+distance(b.p,centre)*.28});}}
      proposals.sort((a,b)=>a.score-b.score);let added=false;
      // Retain established successful surveys. If coarse endpoint cells blocked
      // every one, retry with the router's exact junction-end treatment; all
      // water, occupancy, ford and doubled-way checks still apply.
      for(const mode of ['survey','junction','source']){for(const c of (mode==='source'?proposals.filter(c=>c.a.r.road&&c.a.r.road===c.b.r.road):proposals).slice(0,100)){
        const {a,b}=c,delta=[b.p[0]-a.p[0],b.p[1]-a.p[1]],branch=(v,into)=>{const n=[-v[1],v[0]],sign=(n[0]*delta[0]+n[1]*delta[1])*(into?1:-1)>0?1:-1;return n.map(x=>x*sign);};
        const leave=a.end?a.t.map(x=>x*a.end):branch(a.t,true),arrive=b.end?b.t.map(x=>-x*b.end):branch(b.t,false).map(x=>-x);
        const possible=P.satellites.filter(h=>distance(a.p,[h.x,h.y])+distance([h.x,h.y],b.p)<c.d*1.22&&GM.ptSeg(h.x,h.y,...a.p,...b.p).d>35).sort((x,y)=>distance(a.p,[x.x,x.y])-distance(a.p,[y.x,y.y]))[0];
        let points;
        if(mode==='source'){
          // A dry gap between two retained pieces of the SAME Region road is
          // already surveyed authority. Keep that exact gap as a last resort,
          // never an invented shortcut or an unchecked water crossing.
          const road=F.roads.find(r=>r.id===a.r.road);if(!road)continue;const L=V.line(road.points),u=L.nearest(...a.p),v=L.nearest(...b.p);
          if(u.d>.1||v.d>.1)continue;const lo=Math.min(u.s,v.s),hi=Math.max(u.s,v.s);
          points=[u.s<v.s?a.p:b.p,...road.points.filter((_,k)=>L.cum[k]>lo+.01&&L.cum[k]<hi-.01),u.s<v.s?b.p:a.p].map(p=>p.slice());if(u.s>v.s)points.reverse();
          const gap=V.line(points);let meet={s:gap.length,p:points.at(-1)};
          // A previously surveyed approach may meet this original gap before
          // the chosen source endpoint. Stop at its FIRST real contact rather
          // than laying a doubled road alongside the connected portion.
          const take=(s,p)=>{if(s>.01&&s<meet.s)meet={s,p};};
          for(let k=0;k+1<points.length;k++){const p=points[k],q=points[k+1],length=gap.cum[k+1]-gap.cum[k];
            for(const r of components.get(root))for(let j=0;j+1<r.points.length;j++){
              const c=r.points[j],d=r.points[j+1],hit=GM.segInt(...p,...q,...c,...d);if(hit)take(gap.cum[k]+hit.t*length,[p[0]+hit.t*(q[0]-p[0]),p[1]+hit.t*(q[1]-p[1])]);
              for(const end of [c,d]){const at=GM.ptSeg(...end,...p,...q);if(at.d<1e-6)take(gap.cum[k]+at.t*length,end.slice());}
            }
          }
          if(meet.s<gap.length)points=[...points.filter((_,k)=>gap.cum[k]<meet.s-.01),meet.p];
          const kept=V.line(points);let blocked=false;for(let s=0;s<=kept.length;s+=2){const p=kept.at(s),i=site.at(p.x,p.y);if(i<0||P.occ[i]>0||P.occ[i]===V.RESERVED){blocked=true;break;}}if(blocked)continue;
        }else points=survey(P,a.p,b.p,{leave,arrive,via:possible?[[possible.x,possible.y]]:[],junction:mode==='junction'});
        if(!points)continue;
        points=V.snapEnd(V.snapEnd(points,[a.r],true),components.get(root),false);
        const cls=a.r.class==='road'?'road':'lane';if(V.runsAlong(points,{class:cls,roadClass:a.r.roadClass},P.routes)||!V.fordableLine(F,points)||points.some((p,k)=>k&&!V.waterClear(F,points[k-1],p,false,0)))continue;
        const r=V.addRoute(P,{class:cls,...(cls==='road'?{road:a.r.road,roadClass:a.r.roadClass}:{}),points,origin:'local',approach:cls==='road'});
        const front=V.addFront(P,r,points,[-1,1],6);if(dense)front.weight=2.4;added=true;break;
      }if(added)break;}
      if(!added)throw new Error('Village access: a frame approach or existing bridge cannot join the dry local network.');
    }
    if(!connected)throw new Error('Village access: the bounded approach survey could not connect the network. No map was changed.');
    P.joined=true;return true;
  }

  // A linear village fills its axis first: the two arms leaving the hub most nearly opposite each other. Other arms
  // (a side road at a junction) take lots only once the axis is far from the core.
  V.weighAxis = function (P) {
    const hub = P.hub, arms = P.fronts.filter(f => f.route.class !== 'track' && Math.hypot(f.line.points[0][0] - hub[0], f.line.points[0][1] - hub[1]) < 45);
    if (arms.length < 3) return;
    const dir = (f) => { const p = f.line.at(60); return Math.atan2(p.y - hub[1], p.x - hub[0]); };
    let pair = null, best = -1;
    for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) { const d = Math.abs(Math.atan2(Math.sin(dir(arms[i]) - dir(arms[j])), Math.cos(dir(arms[i]) - dir(arms[j])))); if (d > best) { best = d; pair = [arms[i], arms[j]]; } }
    for (const f of arms) if (!pair.includes(f)) f.weight = 2.5;
  };

  // A planned village is laid out before it is settled: one straight main street, a parallel back lane on each side, cross
  // lanes at their ends and between, and even plots that run from the street to the lane. An inherited road that passes
  // straight through the hub is the main street; otherwise the street is the best of twelve bearings through the core, by
  // the passable ground it holds and how nearly it follows the contour, and it joins the network by a short street.
  V.planPlannedAxis = function (P) {
    const { site, core } = P, F = site.F, G = site.G, half = Math.max(95, Math.min(480, P.demand.households * (P.composition.core === 'dense' ? 2 : 2.9)));
    const road = P.fronts.filter(f => f.route.class === 'road' && Math.hypot(f.line.points[0][0] - P.hub[0], f.line.points[0][1] - P.hub[1]) < 45);
    // A road is a straight main street only if it runs straight well beyond the first houses, however short the street need be.
    const trial = Math.max(half, 170);
    const straight = (f) => { const L = f.line, end = L.at(Math.min(L.length, trial)), a = L.points[0]; for (let s = 0; s <= Math.min(L.length, trial); s += 10) { const p = L.at(s); if (GM.ptSeg(p.x, p.y, a[0], a[1], end.x, end.y).d > 9) return false; } return L.length >= trial * .6; };
    const heading = (f) => { const a = f.line.points[0], b = f.line.at(Math.min(f.line.length, trial)), l = Math.hypot(b.x - a[0], b.y - a[1]) || 1; return [(b.x - a[0]) / l, (b.y - a[1]) / l]; };
    const ok = (x, y) => { const i = site.at(x, y); return i >= 0 && site.open(i) && !G.wet[i] && !site.river[i] && (P.occ[i] === 0 || P.occ[i] === V.ROUTE) && x > 15 && y > 15 && x < F.W - 15 && y < F.H - 15; };
    // Two straight arms of a road, one each way out of the hub.
    let pair = null; const arms = road.filter(straight);
    for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) { const p = heading(arms[i]), q = heading(arms[j]); if (p[0] * q[0] + p[1] * q[1] < -.95) pair = pair ?? [arms[i], arms[j]]; }
    if (pair) {
      P.joined = true; for (const f of P.fronts) if (!pair.includes(f)) f.weight = 2.5;
      const p = heading(pair[0]), q = heading(pair[1]), l = Math.hypot(p[0] - q[0], p[1] - q[1]), t = [(p[0] - q[0]) / l, (p[1] - q[1]) / l];
      planLadder(P, ok, P.hub, t, Math.min(half, pair[1].line.length), Math.min(half, pair[0].line.length)); return;
    }
    const fall = site.fall(site.at(core.x, core.y));
    let best = null;
    for (let k = 0; k < 12; k++) {
      // It may cross another way but never run along one: more than 15 m in a corridor ends it.
      const a = k * Math.PI / 12, t = [Math.cos(a), Math.sin(a)], reach = (sign) => { let s = 0, run = 0; while (s < Math.max(half, 180)) { const p = [core.x + t[0] * sign * (s + 5), core.y + t[1] * sign * (s + 5)], q = [core.x + t[0] * sign * s, core.y + t[1] * sign * s];
        if (!ok(p[0], p[1]) || !V.waterClear(F, q, p, false, 1)) break; run = P.occ[site.at(p[0], p[1])] === V.ROUTE ? run + 5 : 0; if (run > 15) { s = Math.max(0, s - 15); break; } s += 5; } return s; };
      const a1 = reach(1), a0 = reach(-1), score = Math.min(a0, a1) * 2 + Math.max(a0, a1) - 140 * Math.abs(t[0] * fall[0] + t[1] * fall[1]);
      const line = [[core.x - t[0] * a0, core.y - t[1] * a0], [core.x + t[0] * a1, core.y + t[1] * a1]];
      if (a0 + a1 >= 150 && (!best || score > best.score + 1e-9) && !V.runsAlong(line, 'street', P.routes)) best = { score, t, a0, a1 };
    }
    if (!best) return;
    // Where roads leave only one way free, the street runs that way and may take the length the other side gave up.
    const { t } = best, whole = Math.max(160, half * 2), a0 = Math.min(best.a0, Math.max(half, whole - best.a1)), a1 = Math.min(best.a1, Math.max(half, whole - best.a0)), A = [core.x - t[0] * a0, core.y - t[1] * a0], B = [core.x + t[0] * a1, core.y + t[1] * a1], points = [A];
    for (let s = 20 - a0; s < a1 - 10; s += 20) points.push([core.x + t[0] * s, core.y + t[1] * s]);
    points.push(B);
    const street = V.addRoute(P, { class: 'street', points, origin: 'local', planned: true }), at = V.line(points).nearest(core.x, core.y);
    for (const f of P.fronts) f.weight = 2.5;
    const L = V.line(points);
    for (const half of [[[at.x, at.y], ...points.filter((_, k) => L.cum[k] > at.s + .5)], [[at.x, at.y], ...points.filter((_, k) => L.cum[k] < at.s - .5).reverse()]]) if (half.length >= 2) V.addFront(P, street, half, [-1, 1], 6);
    P.hub = [at.x, at.y]; P.joined = true;
    planLadder(P, ok, P.hub, t, a0, a1);
    // The planned streets join the inherited roads by a short street from their nearer end, unless they already meet one.
    const roads = P.routes.filter(r => r.class === 'road'), own = P.routes.filter(r => r.planned);
    if (roads.length && !own.some(o => o.points.some((p, k) => roads.some(r => k && r.points.some((q, j) => j && GM.segInt(...o.points[k - 1], ...p, ...r.points[j - 1], ...q)) || V.line(r.points).nearest(p[0], p[1]).d < V.halfWidth(r) + 3)))) {
      const away = p => Math.min(...roads.map(r => V.line(r.points).nearest(p[0], p[1]).d)), inner = [];
      for (let s = 40; s < L.length - 30; s += 40) { const p = L.at(s); inner.push([p.x, p.y]); }
      for (const end of [...[A, B].sort((p, q) => away(p) - away(q)), ...inner.sort((p, q) => away(p) - away(q))]) {
        const join = P.router.route(end, (j) => { const i = P.router.cellAt(j); return P.occ[i] === V.ROUTE && !own.some(o => o.seq === P.owner[i]); }, { most: 1400 });
        if (!join || join.points.length < 2) continue;
        const pts = V.snapEnd(V.snapEnd(join.points, [street], true), roads, false); if (V.runsAlong(pts, 'street', P.routes) || V.doubledSpan(P, pts, 'street')) continue;
        const r = V.addRoute(P, { class: 'street', points: pts, origin: 'local' }); V.addFront(P, r, pts, [-1, 1], 10).weight = 2.5; break;
      }
    }
  };
  // The back lanes of a planned street through `at` along `t`, from `a0` metres behind to `a1` ahead: each runs parallel at
  // one even plot's depth for as far as the ground allows and returns to the street at both ends. The street's plots end on
  // it, and its far side takes the next row. Ground that will not hold a lane on one side leaves that side without one.
  function planLadder(P, ok, at, t, a0, a1) {
    const F = P.site.F, D = P.style.pitch, place = (s, b) => [at[0] + t[0] * s - t[1] * b, at[1] + t[1] * s + t[0] * b];
    const clear = (p, q) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]); for (let s = 0; s <= l; s += 4) if (!ok(p[0] + (q[0] - p[0]) * s / l, p[1] + (q[1] - p[1]) * s / l)) return false; return V.waterClear(F, p, q, true, 3); };
    let made = 0;
    for (const side of [1, -1]) {
      const b = D * side, runs = []; let start = null;
      for (let s = -a0; s <= a1 + .1; s += 10) { const good = clear(place(s, b), place(Math.min(a1, s + 10), b)) && s + 10 <= a1 + .1; if (good && start === null) start = s; if (!good && start !== null) { runs.push([start, s]); start = null; } }
      runs.sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]));
      for (let [u, v] of runs.slice(0, 2)) {
        while (v - u >= 80 && !clear(place(u, 0), place(u, b))) u += 10; while (v - u >= 80 && !clear(place(v, 0), place(v, b))) v -= 10; if (v - u < 80) continue;
        const pts = [place(u, 0), place(u, b), place(v, b), place(v, 0)]; if (V.doubledSpan(P, pts, 'lane')) continue;
        const lane = V.addRoute(P, { class: 'lane', points: pts, origin: 'local', planned: true }), front = V.addFront(P, lane, [place(u, b), place(v, b)], [side], 4); front.weight = 1.25; made++;
        // Cross lanes keep the blocks of plots to a walkable length.
        const blocks = Math.round((v - u) / 170); for (let k = 1; k < blocks; k++) { const s = u + (v - u) * k / blocks, cross = [place(s, 0), place(s, b)]; if (clear(...cross) && !V.doubledSpan(P, cross, 'lane')) V.addRoute(P, { class: 'lane', points: cross, origin: 'local', planned: true }); }
        break;
      }
    }
    return made;
  }

  // A central place beside the main way at the hub: the green of a common-centred village, or a trading village's
  // market. Rounded, its long side along the way and set back from the verge; a lane runs round its other three sides
  // from the way and back, and holdings face it from beyond that lane and from across the way. Bounded tries: either
  // side at three sizes, centred on the hub or just beyond its junction. Returns the place, or null.
  V.planPlace = function (P, kind, ha) {
    const { site } = P, F = site.F, G = site.G, hub = P.hub;
    const near = P.fronts.filter(f => f.route.class !== 'track' && f.line.nearest(hub[0], hub[1]).d < 30);
    if (!near.length) return null;
    const main = near.sort((a, b) => (b.route.class === 'road') - (a.route.class === 'road') || b.line.length - a.line.length)[0], route = main.route, L = V.line(route.points), q = L.nearest(hub[0], hub[1]);
    const laneHw = V.WIDTH.lane / 2, hw = V.halfWidth(route), others = P.routes.filter(r => r !== route);
    for (const scale of [1, .78, .6]) for (const offset of [0,-.65,.65]) for (const side of [1, -1]) {
      const area = ha * 1e4 * scale, len = Math.sqrt(area * 2.4), wide = area / len, set = hw + 3.5, o = laneHw + 1.4;
      const s=q.s+len*offset;if(s-len/2-o<0||s+len/2+o>L.length)continue;
      const centreAt=L.at(s),ta=L.at(s-15),tb=L.at(s+15),tl=Math.hypot(tb.x-ta.x,tb.y-ta.y)||1,t=[(tb.x-ta.x)/tl,(tb.y-ta.y)/tl],n=[-t[1],t[0]];
      const at = (a, b) => [centreAt.x + t[0] * a + n[0] * side * b, centreAt.y + t[1] * a + n[1] * side * b];
      const ring = GM.chaikin([at(-len / 2, set), at(len / 2, set), at(len / 2, set + wide), at(-len / 2, set + wide)], 2, true);
      const ends = [-len / 2 - o, len / 2 + o].map(a => { const p = L.nearest(...at(a, 0)); return [p.x, p.y]; });
      const lane = [ends[0], ...GM.chaikin([at(-len / 2 - o, hw + 2), at(-len / 2 - o, set + wide + o), at(len / 2 + o, set + wide + o), at(len / 2 + o, hw + 2)], 2, false), ends[1]];
      if (ring.some(([x, y]) => x < 20 || y < 20 || x > F.W - 20 || y > F.H - 20) || lane.some(([x, y]) => x < 10 || y < 10 || x > F.W - 10 || y > F.H - 10)) continue;
      let bad = false; const cells = [];
      V.cellsInPolygon(G, [ring], i => { if (!site.open(i) || P.occ[i] !== 0 || G.wet[i] || site.river[i]) bad = true; cells.push(i); });
      if (bad || !cells.length) continue;
      // The lane: dry, open, clear of every other way except where it leaves and rejoins the main one, and clear of lots.
      for (let k = 0; k + 1 < lane.length && !bad; k++) { const a = lane[k], b = lane[k + 1];
        if (!V.waterClear(F, a, b, true, laneHw)) bad = true;
        for (let u = 0; u <= 1 && !bad; u += .25) { const p=[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u],i=site.at(...p);
          // The lane deliberately starts/ends ON its main way. Only that way's
          // short joining corridor is allowed; other occupied ground stays barred.
          const arrival=i>=0&&P.occ[i]===V.ROUTE&&P.owner[i]===route.seq&&ends.some(e=>Math.hypot(e[0]-p[0],e[1]-p[1])<hw+laneHw+2);
          if(i<0||!site.open(i)||P.occ[i]!==0&&!arrival)bad=true; }
        if (!bad && others.some(r => r.points.some((p, m) => m && GM.segInt(...a, ...b, ...r.points[m - 1], ...p)))) bad = true;
        if (!bad && P.holdings.some(h => !V.segmentClear(a, b, h.ring, laneHw + .5))) bad = true; }
      if (bad||V.runsAlong(lane,'lane',P.routes)||!V.fordableLine(F,lane)) continue;
      for (const i of cells) P.occ[i] = V.RESERVED;
      const way = V.addRoute(P, { class: 'lane', points: lane, origin: 'local', place: kind }), mid = V.line(lane).at(V.line(lane).length / 2), centre = GM.centroid(ring);
      const outer = ((-mid.ty) * (centre[0] - mid.x) + mid.tx * (centre[1] - mid.y)) > 0 ? -1 : 1, front = V.addFront(P, way, lane, [outer], 4);
      if (kind === 'market') front.market = true;
      // A green village is built round its green: the frontage facing it fills before any other.
      if (kind === 'green') { for (const f of P.fronts) if (f !== front) f.weight = Math.max(f.weight ?? 1, 1.8); front.weight = .5; }
      // Lots on the place's side of the main way stop where the place begins; across the way they face it.
      const place = { kind, ring, point: centre, lane: way };
      (P.places ??= []).push(place); P.router.refresh();
      return place;
    }
    return null;
  };

  // A clustered core develops between its approaches, not only in outward arms.
  // Join nearby arms across useful dry ground before allocating houses. The router
  // supplies the alignment; there is no decorative loop or invented crossing.
  V.planCoreLanes = function(P) {
    if(P.networkPrepared){
      if(P.demand.households<45||P.places?.some(p=>p.kind==='green'&&p.lane))return;
      const F=P.site.F,centre=[P.core.x,P.core.y],reach=Math.max(120,Math.min(300,P.demand.coreRadius*1.45)),graph=V.routeGraph(P.routes,F),nodes=new Map(graph.nodes.map(n=>[n.id,{...n,edges:[]}])) ;
      for(const s of graph.sections){const length=V.line(s.points).length;nodes.get(s.a).edges.push({to:s.b,length});nodes.get(s.b).edges.push({to:s.a,length});}
      const nearby=[...nodes.values()].filter(n=>n.role!=='entrance'&&Math.hypot(n.p[0]-centre[0],n.p[1]-centre[1])<reach),proposals=[];
      for(const a of nearby.filter(n=>n.edges.length===1)){
        const distances=new Map([[a.id,0]]),heap=new C.Heap();heap.push(0,a.id);
        while(heap.size){const id=heap.pop(),value=heap.key;if(value>distances.get(id))continue;for(const e of nodes.get(id).edges){const d=value+e.length;if(d<(distances.get(e.to)??Infinity)){distances.set(e.to,d);heap.push(d,e.to);}}}
        for(const b of nearby){const length=Math.hypot(b.p[0]-a.p[0],b.p[1]-a.p[1]);if(length<60||length>reach||distances.get(b.id)<length*1.8)continue;
          const routeA=P.routes.find(r=>V.line(r.points).nearest(...a.p).d<.1),routeB=P.routes.find(r=>V.line(r.points).nearest(...b.p).d<.1);if(!routeA||!routeB||routeA===routeB&&distances.get(b.id)<length*2)continue;
          proposals.push({a,b,routeA,routeB,length,score:distances.get(b.id)-length});
        }
      }
      proposals.sort((a,b)=>b.score-a.score);let made=0;const used=new Set();
      for(const c of proposals){if(made>=(P.demand.households>=140?2:1))break;if(used.has(c.a.id)||used.has(c.b.id))continue;
        const direction=(r,p,towards)=>{const L=V.line(r.points),q=L.nearest(...p),v=L.at(q.s),sign=q.s<1?-1:q.s>L.length-1?1:((towards[0]-p[0])*(-v.ty)+(towards[1]-p[1])*v.tx)>0?1:-1;return q.s<1||q.s>L.length-1?[v.tx*sign,v.ty*sign]:[-v.ty*sign,v.tx*sign];};
        let points=survey(P,c.a.p,c.b.p,{leave:direction(c.routeA,c.a.p,c.b.p),arrive:direction(c.routeB,c.b.p,c.a.p).map(x=>-x)});if(!points)continue;
        points=V.snapEnd(V.snapEnd(points,P.routes,true),P.routes,false);if(V.runsAlong(points,'lane',P.routes))continue;
        let useful=0,total=0;const L=V.line(points);
        for(let s=12;s<L.length-12;s+=12){const p=L.at(s);for(const side of [-1,1]){const i=P.site.at(p.x-p.ty*side*18,p.y+p.tx*side*18);total++;if(i>=0&&P.site.open(i)&&!P.site.G.wet[i]&&P.occ[i]===0)useful++;}}
        if(!total||useful<total*.6||!V.fordableLine(F,points))continue;
        const route=V.addRoute(P,{class:'lane',points,origin:'local',coreLane:true});V.addFront(P,route,points,[-1,1],5).weight=.8;made++;used.add(c.a.id);used.add(c.b.id);
      }
      return;
    }
    const form=P.composition.form;
    if(!['clustered','green'].includes(form)||P.demand.population<250||form==='green'&&P.places?.some(p=>p.kind==='green'&&p.lane))return;
    const radius=Math.max(65,Math.min(160,P.demand.coreRadius*.68)),hub=P.hub;
    const arms=P.fronts.filter(f=>['road','street'].includes(f.route.class)&&Math.hypot(f.line.points[0][0]-hub[0],f.line.points[0][1]-hub[1])<45&&f.line.length>radius*.8);
    const candidates=[];
    for(let i=0;i<arms.length;i++)for(let j=i+1;j<arms.length;j++){
      const a=arms[i].line.at(radius),b=arms[j].line.at(radius),la=Math.hypot(a.x-hub[0],a.y-hub[1]),lb=Math.hypot(b.x-hub[0],b.y-hub[1]);
      const cosine=((a.x-hub[0])*(b.x-hub[0])+(a.y-hub[1])*(b.y-hub[1]))/(la*lb||1);
      if(cosine>.65||cosine<-.65)continue;
      for(const scale of [1,.75]){
        const p=arms[i].line.at(radius*scale),q=arms[j].line.at(radius*scale),length=Math.hypot(q.x-p.x,q.y-p.y);
        const result=P.router.route([p.x,p.y],[q.x,q.y],{most:length*3});if(!result||result.points.length<2)continue;
        const points=V.snapEnd(V.snapEnd(result.points,[arms[i].route],true),[arms[j].route],false),line=V.line(points);
        if(line.length>length*1.6||line.length<45||V.runsAlong(points,'lane',P.routes)||!V.fordableLine(P.site.F,points))continue;
        let useful=0,total=0,nearHub=false;
        for(let s=8;s<line.length-8;s+=10){const x=line.at(s);if(Math.hypot(x.x-hub[0],x.y-hub[1])<radius*.4)nearHub=true;
          for(const sign of [-1,1]){const at=P.site.at(x.x-x.ty*sign*20,x.y+x.tx*sign*20);total++;if(at>=0&&P.site.open(at)&&!P.site.G.wet[at]&&P.occ[at]===0)useful++;}
        }
        if(nearHub||useful<total*.65)continue;
        candidates.push({points,score:useful/total*100-line.length*.05,from:arms[i],to:arms[j]});break;
      }
    }
    candidates.sort((a,b)=>b.score-a.score);
    const wanted=P.demand.households>=140?2:1,used=new Set();let made=0;
    for(const c of candidates){
      if(made>=wanted)break;if(used.has(c.from)&&used.has(c.to)||V.runsAlong(c.points,'lane',P.routes))continue;
      const way=V.addRoute(P,{class:'lane',points:c.points,origin:'local',coreLane:true});
      V.addFront(P,way,c.points,[-1,1],5).weight=.78;used.add(c.from);used.add(c.to);made++;
    }
  };

  // Streets grow where the laid-out ones cannot house the village: one lane at a time from a gap or an end of an
  // existing street into the nearest free, dry ground, filled before the next is considered. A village that is already
  // housed never reaches this, so its layout is untouched. A linear village lengthens its own street first and a planned
  // one adds straight streets square to those it has. Bounded; a lane that houses nobody is taken up again.
  V.growStreets = function(P,missing,specials) {
    const {site}=P,F=site.F,form=P.composition.form,straight=form==='planned',tried=[],most=Math.min(48,4+Math.ceil(missing/7));let housed=0,made=0;
    const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]),clusterOf=r=>P.fronts.find(f=>f.route===r&&f.cluster)?.cluster??'nucleus';
    const centreOf=id=>P.hamlets?.find(h=>h.id===id)?.centre??[P.core.x,P.core.y];
    // The run of free ground from a contact along a bearing, and how much of it could hold homes on either side.
    const survey=(from,t,length,own)=>{let run=0,room=0,slope=0;
      for(let s=6;s<=length;s+=6){const p=[from[0]+t[0]*s,from[1]+t[1]*s],i=site.at(...p);
        if(i<0||p[0]<16||p[1]<16||p[0]>F.W-16||p[1]>F.H-16||!site.open(i)||site.G.wet[i]||site.river[i]||P.occ[i]>0||P.occ[i]===V.RESERVED||P.occ[i]===V.ROUTE&&(s>14||P.owner[i]!==own))break;
        run=s;slope+=site.slope[i];
        for(const o of [-26,-15,15,26]){const j=site.at(p[0]-t[1]*o,p[1]+t[0]*o);if(j>=0&&P.occ[j]===0&&site.open(j)&&!site.G.wet[j]&&!site.river[j])room++;}
      }
      return {run,room,slope:slope/Math.max(1,run/6)};};
    while(housed<missing&&made<most){
      const proposals=[];
      for(const r of P.routes){
        if(!['road','street','lane'].includes(r.class)||r.works||r.waterfront&&!r.growth&&form!=='linear')continue;
        const L=V.line(r.points),cluster=clusterOf(r),centre=centreOf(cluster),n=Math.max(1,Math.round(L.length/24));
        for(let k=0;k<=n;k++){const end=r.class!=='road'&&(k===0||k===n),p=L.at(L.length*k/n),from=[p.x,p.y];if(dist(from,centre)>P.demand.reach*1.15||tried.some(q=>dist(q.from,from)<14&&q.count>=3))continue;
          const base=[p.tx,p.ty],out=k===0?-1:1,turn=(a)=>{const c=Math.cos(a),q=Math.sin(a);return [base[0]*c-base[1]*q,base[0]*q+base[1]*c];};
          const options=end?[0,...(straight?[Math.PI/2,-Math.PI/2]:[.45,-.45,1,-1])].map(a=>({t:turn(a).map(x=>x*out),on:a===0})):(straight?[Math.PI/2,-Math.PI/2]:[Math.PI/2,-Math.PI/2,1.15,-1.15,2,-2]).map(a=>({t:turn(a),on:false}));
          for(const {t,on} of options){
            if(tried.some(q=>dist(q.from,from)<14&&q.t[0]*t[0]+q.t[1]*t[1]>.9))continue;
            const length=form==='linear'&&on?230:165,at=survey(from,t,length,r.seq);if(at.run<54||at.room<at.run/6*1.6)continue;
            const mid=[from[0]+t[0]*at.run*.5,from[1]+t[1]*at.run*.5];
            proposals.push({from,t,cluster,centre,r,to:[from[0]+t[0]*(at.run-3),from[1]+t[1]*(at.run-3)],run:at.run,score:at.room*1.15-dist(mid,centre)*(form==='linear'&&on?.05:.32)-at.slope*9+(form==='linear'?(on?90:-70):0)});
          }
        }
      }
      proposals.sort((a,b)=>b.score-a.score);let done=false;
      for(const c of proposals.slice(0,18)){
        const known=tried.find(q=>dist(q.from,c.from)<14);if(known)known.count++;tried.push({from:c.from,t:c.t,count:1});
        const route=P.router.route(c.from,c.to,{most:c.run*9,...(straight?{straight:true}:{})});if(!route||route.points.length<2||V.line(route.points).length>c.run*1.45)continue;
        const points=V.snapEnd(route.points,[c.r],true);
        if(V.runsAlong(points,'lane',P.routes)||!V.fordableLine(F,points)||points.some((p,k)=>k&&!V.waterClear(F,points[k-1],p,false,0))||V.doubledSpan(P,points,'lane'))continue;
        const lane=V.addRoute(P,{class:'lane',points,origin:'local',growth:true}),front=V.addFront(P,lane,points,[-1,1],5);if(c.cluster!=='nucleus')front.cluster=c.cluster;
        const got=V.fillFrontage(P,missing-housed,Infinity,specials,{only:front,cluster:c.cluster,centre:c.centre});
        if(!got){V.dropRoute(P,lane);continue;}
        housed+=got;made++;done=true;break;
      }
      if(!done)break;
    }
    return housed;
  };

  // Satellite hamlets: the several clusters of a dispersed settlement, or the one or two satellites of a large nucleated
  // village. Chosen in compose among bounded candidates (16 bearings at three distances) by the core's own measure of
  // good ground, kept apart from each other and from the core.
  V.satelliteCount = (composition, demand) => {
    const size=Math.max(1,Math.ceil(demand.population/1000));
    if(composition.dispersion==='none')return 0;
    if(composition.dispersion==='few')return Math.min(6,Math.max(1,Math.ceil(size*.5)));
    if(composition.dispersion==='many')return Math.min(14,Math.max(3,size+2));
    return composition.form==='dispersed'?Math.max(2,Math.min(14,Math.round(demand.households*.5/18)))
      :demand.population>=1000?Math.min(10,Math.ceil(demand.population/1300)):0;
  };
  // The ground reachable from the core without crossing Region water except by an inherited road: a hamlet beyond a
  // river with no bridge could only be joined by inventing a crossing, so none is chosen there.
  V.reachable = function (site, core) {
    const { G, F, n, nx, ny } = site, pass = new Uint8Array(n), seen = new Uint8Array(n);
    for (let i = 0; i < n; i++) pass[i] = !site.river[i] && !G.standing[i] ? 1 : 0;
    for (const r of F.roads) for (let k = 0; k + 1 < r.points.length; k++) V.cellsNearSegment(G, ...r.points[k], ...r.points[k + 1], site.c, (i) => { pass[i] = 1; });
    const start = site.at(core.x, core.y); if (start < 0) return seen;
    const stack = [start]; seen[start] = 1;
    while (stack.length) { const i = stack.pop(), x = i % nx, y = (i - x) / nx;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue; const j = yy * nx + xx; if (!seen[j] && pass[j]) { seen[j] = 1; stack.push(j); } } }
    return seen;
  };
  // `from` keeps them beyond the nucleus's own streets (a large village's reach is several hundred metres).
  V.chooseSatellites = function (site, core, count, R, avoid = [], from = 280, reach = null) {
    const F = site.F, out = [], candidates = [];
    if (!count) return out;
    reach ??= V.reachable(site, core);
    for (const r of [from, from + 180, from + 400, ...(count>6?[from+650]:[])]) for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12 + R.range(-.12, .12), x = core.x + r * Math.cos(a), y = core.y + r * Math.sin(a);
      if (x < 70 || y < 70 || x > F.W - 70 || y > F.H - 70) continue;
      const i = site.at(x, y); if (i < 0 || !site.open(i) || site.G.wet[i] || !reach[i]) continue;
      candidates.push({ x, y, score: V.coreScore(site, x, y) - r * .002 });
    }
    candidates.sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y);
    for (const c of candidates) { if (out.length >= count) break; if ([...out, ...avoid, core].some(o => Math.hypot(o.x - c.x, o.y - c.y) < 230)) continue; out.push(c); }
    return out;
  };
  // Each hamlet is reached by a lane of its own from the village's network and has a short street along the contour
  // through it; lots on both are the hamlet's. A hamlet the router cannot reach is left out (the households join the nucleus).
  V.planSatellites = function (P) {
    const { site } = P, R = P.rnd.access, F = site.F;
    P.hamlets = [];
    (P.satellites ?? []).forEach((s0, k) => {
      // A hamlet whose chosen centre the network already passes starts just beside it, never on another way.
      let s = null; for (const r of [0, 30, 55]) { for (let m = 0; m < (r ? 8 : 1) && !s; m++) { const x = s0.x + r * Math.cos(m * Math.PI / 4), y = s0.y + r * Math.sin(m * Math.PI / 4), i = site.at(x, y); if (i >= 0 && site.open(i) && P.occ[i] === 0 && !site.G.wet[i]&&P.routes.every(way=>V.line(way.points).nearest(x,y).d>V.halfWidth(way)+18)) s = { ...s0, x, y }; } if (s) break; }
      if (!s) return;
      const at = site.at(s.x, s.y);
      const contourOf=()=>{const fall=site.fall(at);return fall[0]||fall[1]?Math.atan2(fall[0],-fall[1]):R.range(0,Math.PI);};let contour;
      const network = (j) => P.occ[P.router.cellAt(j)] === V.ROUTE, way = P.router.route([s.x, s.y], network, { most: 4000, toward: [P.core.x, P.core.y] });
      if (!way || way.points.length < 2 || V.line(way.points).length < 8 || V.runsAlong(way.points, 'lane', P.routes,{start:false})) return;
      // The shortest raster link is a feasibility/contact search, not the hamlet's
      // final survey. Continue its contour street gradually into the receiving
      // road instead of imposing the same straight shortcut and T on every group.
      if(P.networkPrepared){
        contour=contourOf();
        const end=way.points.at(-1),receiving=P.routes.map(r=>({r,q:V.line(r.points).nearest(...end)})).sort((a,b)=>a.q.d-b.q.d)[0],q=receiving.q,b=[q.x,q.y],delta=[b[0]-s.x,b[1]-s.y],t=[Math.cos(contour),Math.sin(contour)],sign=t[0]*delta[0]+t[1]*delta[1]>=0?1:-1,p=V.line(receiving.r.points).at(q.s),normal=[-p.ty,p.tx],into=normal[0]*delta[0]+normal[1]*delta[1]>=0?1:-1;
        const surveyed=survey(P,[s.x,s.y],b,{leave:t.map(x=>x*sign),arrive:normal.map(x=>x*into)});
        if(surveyed&&!V.runsAlong(surveyed,'lane',P.routes,{start:false}))way.points=surveyed;
      }
      // The through street will continue this lane at its hamlet end. That end
      // cannot receive the isolated-dead-end exemption from the doubled-way guard.
      const snapped = V.snapEnd(way.points, P.routes, false); if (!V.fordableLine(F, snapped)||V.runsAlong(snapped,'lane',P.routes,{start:false})) return;
      const id = 'hamlet-' + (k + 1), lane = V.addRoute(P, { class: 'lane', points: snapped, origin: 'local', hamlet: id });
      V.addFront(P, lane, lane.points, [-1, 1], 6).cluster = id;
      contour??=contourOf();
      const leave = Math.atan2(lane.points[1][1] - s.y, lane.points[1][0] - s.x);
      // A fishers' hamlet lives along its waterfront, laid with the works; others get a short street along the contour.
      for (const turn of s.works === 'landing' ? [] : [0, Math.PI]) {
        const a = contour + turn; if (Math.abs(Math.atan2(Math.sin(a - leave), Math.cos(a - leave))) < .7) continue;
        const length=Math.min(240,95+Math.max(0,P.demand.population-2000)*.02),target = [Math.max(20, Math.min(F.W - 20, s.x + Math.cos(a) * length)), Math.max(20, Math.min(F.H - 20, s.y + Math.sin(a) * length))], ti = site.at(...target);
        if (ti < 0 || !site.open(ti) || P.occ[ti] !== 0) continue;
        const arm = P.router.route([s.x, s.y], target, { most: Math.max(400,length*5) }); if (!arm || arm.points.length < 2 || V.line(arm.points).length < 45 || V.runsAlong(arm.points, 'lane', P.routes)) continue;
        V.addFront(P, V.addRoute(P, { class: 'lane', points: arm.points, origin: 'local', hamlet: id }), arm.points, [-1, 1], 8).cluster = id;
      }
      P.hamlets.push({ id, centre: [s.x, s.y], works: s.works ?? null });
    });
    return P.hamlets.length;
  };
})();
