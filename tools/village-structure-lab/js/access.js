/* eslint-disable */
// Village access: a bounded least-cost router on the planning raster, village streets as
// polylines with frontage, and the one planar route graph (City's shared `Graph`) from which
// stored route sections and nodes are read. Parent frame contacts and actual crossings stay fixed; no
// village route may cross inherited water, wetland is avoided and a local stream is forded.
(function initialise() {
  'use strict';
  const V = (globalThis.VillageLab = globalThis.VillageLab || {}), C = globalThis.CityLab, GM = C.geom;
  (V.initialisers = V.initialisers || {})['access'] = initialise;

  // Carriageway widths in metres: rural roads stay narrow; nothing is urban-wide. A drove is a grassy way between
  // hedges, wide enough for a herd, from a pastoral village out to its grazing.
  V.WIDTH = { primary: 7, secondary: 5.5, trail: 4, street: 5, lane: 3.5, track: 2.5, drove: 6 };
  V.ROUTE_CLASSES = ['road', 'street', 'lane', 'drove', 'track'];
  V.halfWidth = (route) => (route.class === 'road' ? V.WIDTH[route.roadClass] ?? 4 : V.WIDTH[route.class]) / 2;

  // Occupancy codes of the planning raster: 0 free, >0 a holding (index + 1),
  // ROUTE a route corridor, RESERVED a landmark or green.
  V.ROUTE = -1; V.RESERVED = -2;

  // Equal-error curve vertices must choose the same index on Node and Chromium.
  // Compare squared errors on a sub-micrometre decision grid; retained geometry
  // is untouched. City's shared simplifier and accepted outputs remain unchanged.
  V.simplifyWay = function(points,tolerance) {
    if(points.length<3)return points.slice();
    const q=points.map(p=>p.map(v=>Math.round(v*1e6)/1e6)),keep=new Uint8Array(q.length),stack=[[0,q.length-1]];keep[0]=keep[q.length-1]=1;
    while(stack.length){const [from,to]=stack.pop(),a=q[from],b=q[to],dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;let index=-1,most=Math.round(tolerance*tolerance*1e8);
      for(let k=from+1;k<to;k++){const p=q[k],t=length?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)):0,x=p[0]-a[0]-dx*t,y=p[1]-a[1]-dy*t,error=Math.round((x*x+y*y)*1e8);
        if(error>most){most=error;index=k;}}
      if(index>=0){keep[index]=1;stack.push([from,index],[index,to]);}
    }
    return points.filter((_,k)=>keep[k]);
  };

  // Parent routes contribute frame contacts and real crossing/unsafe spans, not
  // an interior star. Keep these short pieces exactly; Village plans the dry gaps.
  // This same recipe is used by generation and the independent structural check.
  V.inheritedAccess = function(F,G) {
    const out=[];
    for(const road of F.roads){
      const L=V.line(road.points),intervals=[],add=(a,b)=>intervals.push([Math.max(0,a),Math.min(L.length,b)]);
      for(const e of road.entrances){const s=L.nearest(...e.point).s;add(s< L.length/2?s:s-36,s<L.length/2?s+36:s);}
      for(let s=0;s<L.length;s+=5){const p=L.at(s),q=L.at(Math.min(L.length,s+5)),i=G.idx(p.x,p.y);
        if(!V.waterClear(F,[p.x,p.y],[q.x,q.y],true,12)||i<0||!G.buildable[i]||G.wet[i]||G.slopeN[i]*C.SAGA_SLOPE.steep>=C.SAGA_SLOPE.sheer)add(s-25,s+30);
      }
      // A wholly internal parent fragment still represents known access. Its
      // ends are contacts, rather than a requirement to keep its straight middle.
      if(!road.entrances.length){add(0,Math.min(25,L.length));add(Math.max(0,L.length-25),L.length);}
      intervals.sort((a,b)=>a[0]-b[0]);const merged=[];
      for(const interval of intervals){const last=merged.at(-1);if(last&&interval[0]<=last[1]+3)last[1]=Math.max(last[1],interval[1]);else merged.push(interval.slice());}
      for(const [a,b] of merged){if(b-a<.1)continue;const first=L.at(a),last=L.at(b),points=[[first.x,first.y],...road.points.filter((_,j)=>L.cum[j]>a+.01&&L.cum[j]<b-.01),[last.x,last.y]];
        out.push({road:road.id,roadClass:road.class,points});}
    }
    return out;
  };

  // A Village without a parent map inherits no road. Its own approaches are surveyed first, as a Region's would arrive: from
  // the frame to the village point over the easiest ground, squarely through streams and never across a river or standing
  // water. The village is then laid out along them, so its streets, plots and gates meet its roads instead of stopping
  // short of the frame. One road for a hamlet, two or three for a larger place, well apart. An island has none.
  V.ownApproaches = function(F,G,seed,people) {
    if(!F.source.independent||F.roads.length)return [];
    const site=V.site(F,G),R=C.rng(C.hash(seed>>>0,V.nameKey('own-approaches'))),dry=(x,y)=>{const i=site.at(x,y);return i>=0&&site.open(i)&&!G.wet[i]&&!site.river[i]&&!G.water[i];};
    let hub=null;for(let r=0;r<=250&&!hub;r+=10)for(let k=0;k<(r?24:1);k++){const p=[F.point[0]+Math.cos(k*Math.PI/12)*r,F.point[1]+Math.sin(k*Math.PI/12)*r];if(dry(...p)){hub=p;break;}}
    if(!hub)return [];
    const reach=V.reachable(site,{x:hub[0],y:hub[1]}),exits=[],step=Math.max(40,(F.W+F.H)/45),gap=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
    const edge=[];for(let x=60;x<F.W-60;x+=step)edge.push([x,0],[x,F.H]);for(let y=60;y<F.H-60;y+=step)edge.push([0,y],[F.W,y]);
    for(const p of edge){
      const inside=[Math.max(6,Math.min(F.W-6,p[0])),Math.max(6,Math.min(F.H-6,p[1]))],i=site.at(...inside);if(!dry(...inside)||!reach[i])continue;
      const d=Math.hypot(p[0]-hub[0],p[1]-hub[1]);if(d<120)continue;let going=0,n=0;for(let s=10;s<d;s+=15,n++){const j=site.at(hub[0]+(p[0]-hub[0])*s/d,hub[1]+(p[1]-hub[1])*s/d);going+=j<0||!site.open(j)||site.river[j]||G.standing[j]?8:1+site.slope[j]*1.6+(G.water[j]?3:0)+(G.wet[j]?3:0);}
      exits.push({p,a:Math.atan2(p[1]-hub[1],p[0]-hub[0]),going:going/Math.max(1,n)});
    }
    const wanted=people<90?1:people<700?2:3,base=R.range(0,Math.PI*2),router=V.router(site,new Int32Array(site.n)),roads=[];
    for(let k=0;k<wanted;k++){
      const aim=!k?base:roads[0].a+(wanted===2?Math.PI*R.range(.8,1.2):k*Math.PI*2/3+R.range(-.3,.3)),roadClass=!k&&people>=250?'secondary':'trail';
      const list=exits.filter(e=>roads.every(r=>gap(r.a,e.a)>1.15)).map(e=>({...e,score:e.going+gap(e.a,aim)*(k?1.1:.5)})).sort((x,y)=>x.score-y.score);
      const tried=[];
      for(const e of list){
        if(tried.length>=8)break;if(tried.some(t=>gap(t,e.a)<.14))continue;tried.push(e.a);
        const d=Math.hypot(e.p[0]-hub[0],e.p[1]-hub[1]),made=router.route(hub,e.p,{most:d*12});if(!made||made.points.length<2||V.line(made.points).length>d*1.6)continue;
        const points=made.points.map(p=>p.slice());points[points.length-1]=e.p.slice();
        if(!V.fordableLine(F,points)||points.some((p,j)=>j&&!V.waterClear(F,points[j-1],p,false,0))||V.runsAlong(points,{class:'road',roadClass},roads.map(r=>({class:'road',roadClass:r.roadClass,points:r.points}))))continue;
        const L=V.line(points),q=L.at(Math.min(70,L.length));if(roads.some(r=>gap(r.leaves,Math.atan2(q.y-hub[1],q.x-hub[0]))<.75))continue;
        roads.push({a:e.a,leaves:Math.atan2(q.y-hub[1],q.x-hub[0]),roadClass,points});break;
      }
      if(!roads.length&&k===0)return [];
    }
    return roads.map((r,k)=>{const points=r.points.slice().reverse(),d=Math.hypot(points[1][0]-points[0][0],points[1][1]-points[0][1])||1;return {id:'own-approach-'+(k+1),class:r.roadClass,points,entrances:[{point:points[0].slice(),direction:[(points[1][0]-points[0][0])/d,(points[1][1]-points[0][1])/d],entering:true}]};});
  };

  // Refine a coarse alignment BEFORE it acquires frontage. Broad, easier benches
  // can bend a rural way between its fixed destinations. Targets come from actual
  // slope/cover, then relax together; no per-vertex wobble or renderer-only curve.
  // Every original vertex stays fixed. Water/crossing spans and other junctions
  // are pinned by the caller or remain unchanged when no safe refinement fits.
  V.alignWay = function(site,points,opts={}) {
    const maximum=opts.maxOffset??16,out=[points[0]],{F,G}=site;
    const ease=(p)=>{const i=site.at(...p);return i<0||!site.open(i)||G.wet[i]||G.water[i]?Infinity:1+site.slope[i]*1.8+(G.cover[i]===1?.3:0);};
    for(let k=0;k+1<points.length;k++){
      const a=points[k],b=points[k+1],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if(length<65||opts.fixed?.(a,b)||!V.waterClear(F,a,b,true,12)){out.push(b);continue;}
      const t=[(b[0]-a[0])/length,(b[1]-a[1])/length],n=[-t[1],t[0]],count=Math.max(3,Math.ceil(length/38)),limit=Math.min(maximum,length*.08),offsets=[0];
      for(let j=1;j<count;j++){
        const s=length*j/count,p=[a[0]+t[0]*s,a[1]+t[1]*s];let best={d:0,score:Infinity};
        for(const d of [0,-limit*.5,limit*.5,-limit,limit]){
          const q=[p[0]+n[0]*d,p[1]+n[1]*d];
          if(opts.blocked?.(q)||!V.waterClear(F,p,q,true,2))continue;
          const score=[-8,0,8].reduce((sum,u)=>sum+ease([q[0]+t[0]*u,q[1]+t[1]*u]),0)/3+Math.abs(d)*.006;
          if(score<best.score-1e-8)best={d,score};
        }
        offsets.push(best.d);
      }
      offsets.push(0);
      for(let pass=0;pass<3;pass++){const prior=offsets.slice();for(let j=1;j<count;j++)offsets[j]=(prior[j-1]+2*prior[j]+prior[j+1])/4;}
      const raw=offsets.map((d,j)=>[a[0]+t[0]*length*j/count+n[0]*d,a[1]+t[1]*length*j/count+n[1]*d]);
      let fitted=V.simplifyWay(GM.chaikin(raw,2,false),.3);fitted[0]=a;fitted[fitted.length-1]=b;
      // A straight interval remains straight where the ground gives no reason to
      // leave it. The full finite corridor, not just its sample points, must fit.
      if(Math.max(...offsets.map(Math.abs))<.35||fitted.some((p,j)=>j&&(!V.waterClear(F,fitted[j-1],p,true,1)||!opts.clear(fitted[j-1],p))))fitted=[a,b];
      out.push(...fitted.slice(1));
    }
    // Fillet safe dry transitions BEFORE frontage/occupancy is allocated. Unlike
    // smoothing in a renderer, this line is the one used by the graph and lots.
    const joined=[out[0]],pins=new Set([out[0],out.at(-1)]);
    for(let j=1;j+1<out.length;j++){
      const a=out[j-1],b=out[j],c=out[j+1],ab=Math.hypot(b[0]-a[0],b[1]-a[1]),bc=Math.hypot(c[0]-b[0],c[1]-b[1]);
      const cut=Math.min(24,ab*.28,bc*.28,maximum*1.5),cos=((b[0]-a[0])*(c[0]-b[0])+(b[1]-a[1])*(c[1]-b[1]))/(ab*bc||1);
      const protectedSpan=opts.fixed?.(a,b)||opts.fixed?.(b,c)||!V.waterClear(F,a,c,true,12);
      if(protectedSpan)pins.add(b);
      if(cut<2||cos<-.3||cos>.9995||protectedSpan){joined.push(b);continue;}
      const p=[b[0]+(a[0]-b[0])*cut/ab,b[1]+(a[1]-b[1])*cut/ab],q=[b[0]+(c[0]-b[0])*cut/bc,b[1]+(c[1]-b[1])*cut/bc],curve=[];
      for(let n=0;n<=6;n++){const t=n/6,u=1-t;curve.push([u*u*p[0]+2*u*t*b[0]+t*t*q[0],u*u*p[1]+2*u*t*b[1]+t*t*q[1]]);}
      if(curve.some((p,k)=>opts.blocked?.(p)||k&&(!V.waterClear(F,curve[k-1],p,true,1)||!opts.clear(curve[k-1],p))))joined.push(b);
      else joined.push(...curve);
    }
    joined.push(out.at(-1));
    // Reduce redundant samples only BETWEEN fixed contacts/crossing vertices.
    // Keeping every tiny fillet sample multiplies later exact parcel work; a
    // global simplification would instead be allowed to shave a protected span.
    const result=[joined[0]];let from=0;
    for(let j=1;j<joined.length;j++)if(pins.has(joined[j])){
      const part=joined.slice(from,j+1),simple=V.simplifyWay(part,.12);
      const safe=simple.every((p,k)=>!k||V.waterClear(F,simple[k-1],p,true,1)&&opts.clear(simple[k-1],p));
      result.push(...(safe?simple:part).slice(1));from=j;
    }
    return result;
  };

  V.inheritedWay = function(site,road,roads,planned=false) {
    if(planned)return road.points.map(p=>p.slice());
    const points=[],others=roads.filter(r=>r!==road),fixed=V.inheritedAccess(site.F,site.G).filter(p=>p.road===road.id),line=V.line(road.points);
    for(let j=0;j+1<road.points.length;j++){
      const a=road.points[j],b=road.points[j+1],parts=[{t:0,p:a},{t:1,p:b}];
      for(const part of fixed)for(const p of [part.points[0],part.points.at(-1)]){const near=GM.ptSeg(...p,...a,...b);if(near.d<.01&&near.t>0&&near.t<1)parts.push({t:near.t,p});}
      // Keep the exact junction and a straight arrival on both roads. Refining
      // either side cannot move a Region junction or invent another one nearby.
      for(const r of others)for(let k=0;k+1<r.points.length;k++){
        const hit=GM.segInt(...a,...b,...r.points[k],...r.points[k+1]);if(!hit)continue;
        const delta=18/(Math.hypot(b[0]-a[0],b[1]-a[1])||1);
        for(const u of [Math.max(0,hit.t-delta),hit.t,Math.min(1,hit.t+delta)])parts.push({t:u,p:[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u]});
      }
      parts.sort((p,q)=>p.t-q.t);for(const part of parts.slice(0,-1))if(!points.length||Math.hypot(part.p[0]-points.at(-1)[0],part.p[1]-points.at(-1)[1])>.01)points.push(part.p);
    }
    points.push(road.points.at(-1));
    return V.alignWay(site,points,{maxOffset:10,fixed:(a,b)=>{const s=line.nearest((a[0]+b[0])/2,(a[1]+b[1])/2).s;return fixed.some(p=>{const x=line.nearest(...p.points[0]).s,y=line.nearest(...p.points.at(-1)).s;return s>=x-.01&&s<=y+.01;});},blocked:p=>others.some(r=>V.line(r.points).nearest(...p).d<V.halfWidth({class:'road',roadClass:r.class})+5),
      clear:(a,b)=>V.waterClear(site.F,a,b,true,1)&&others.every(r=>r.points.every((p,k)=>!k||!GM.segInt(...a,...b,...r.points[k-1],...p)))});
  };

  // A* over the planning raster (coarsened only for frames beyond 150,000 cells).
  // Cost is per metre: slope, woods, wetland and fords raise it, existing corridors
  // lower it; inherited water, holdings and reservations are impassable.
  // `holdings` (live) are tested exactly: no routed segment may enter a lot, whatever the raster shows.
  V.router = function (site, occ, holdings = [], policy = {}) {
    const { G, n, nx, ny, c, F } = site, k = Math.max(1, Math.ceil(Math.sqrt(n / 150000))), mx = Math.ceil(nx / k), my = Math.ceil(ny / k), m = mx * my, R = c * k;
    const fine = (j) => Math.min(ny - 1, Math.floor(j / mx) * k + (k >> 1)) * nx + Math.min(nx - 1, (j % mx) * k + (k >> 1));
    const cost = new Float32Array(m), corridor = new Uint8Array(m);
    const cellCost = (i) => {
      if (site.river[i] || occ[i] > 0 || occ[i] === V.RESERVED) return Infinity;
      if (occ[i] === V.ROUTE) return .35;
      const terrain=Math.min(.45*Math.min(site.S.sheer,site.slope[i])+3*Math.max(0,site.slope[i]-site.S.steep),3+C.slopeFriction(site.slope[i])*.35);
      return 1 + terrain + (G.water[i] ? 8 : 0) + (G.wet[i] ? 12 : 0) + (G.cover[i] === 1 ? .2 : 0);
    };
    // Lots change the ground between routes: `stale` is set whenever one is taken, and the next route reads the ground again.
    // `corridor` 1: another way's corridor; 2: the cell beside one, where a way would run along it unseen.
    const refresh = () => {
      for (let j = 0; j < m; j++) { const i = fine(j); cost[j] = cellCost(i); corridor[j] = occ[i] === V.ROUTE ? 1 : 0; }
      for (let j = 0; j < m; j++) { if (corridor[j] !== 1) continue; const x = j % mx, y = (j - x) / mx;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < mx && yy < my && !corridor[yy * mx + xx]) corridor[yy * mx + xx] = 2; } }
      self.stale = false; };
    const self = { stale: true };
    const idx = (x, y) => x < 0 || y < 0 || x > F.W || y > F.H ? -1 : Math.min(my - 1, Math.floor(y / R)) * mx + Math.min(mx - 1, Math.floor(x / R));
    const cx = (j) => Math.min(F.W, ((j % mx) + .5) * R), cy = (j) => Math.min(F.H, (Math.floor(j / mx) + .5) * R);
    const score = new Float64Array(m), came = new Int32Array(m), stamp = new Int32Array(m), streams = [];
    F.channels.forEach((ch, j) => { if (!F.watercourses[j].inherited) for (let k = 0; k + 1 < ch.length; k++) streams.push([ch[k], ch[k + 1], Math.max(ch[k].hw, ch[k + 1].hw)]); });
    const STEPS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    let round = 0;
    // `to` is a point, or a predicate (j, x, y) for "any cell that joins the network".
    // `toward` steers a predicate search; `most` bounds the cost in metres.
    function route(from, to, opts = {}) {
      if (self.stale) refresh();
      const s = idx(from[0], from[1]), goal = typeof to === 'function' ? to : null, t = goal ? -1 : idx(to[0], to[1]);
      if (s < 0 || !goal && (t < 0 || !Number.isFinite(cost[t]))) return null;
      const aim = opts.toward || (goal ? null : to), h = (j) => aim ? Math.hypot(cx(j) - aim[0], cy(j) - aim[1]) * .35 / R : 0;
      const guide=opts.guide&&V.line(opts.guide),guided=new Map(),preference=j=>{if(!guide)return 0;if(!guided.has(j)){const d=guide.nearest(cx(j),cy(j)).d;guided.set(j,Math.min(20,(d/12)**2*1.5));}return guided.get(j);};
      // Another way's corridor costs ordinary ground within 8 m of this way's ends, where it joins or
      // leaves the network (no cheaper, so a way leaving a road gains nothing by running along it first);
      // elsewhere it is dear, so a way crosses others but never runs along beside them.
      const contactReach=opts.junction?Math.max(8,R+2):8;
      const at = (j, p) => Math.hypot(cx(j) - p[0], cy(j) - p[1]) <= contactReach, price = (j) => (!corridor[j] ? cost[j] : at(j, from) || !goal && at(j, to) ? Math.max(1, cost[j]) : corridor[j] === 1 ? 6 : cost[j] + 3)+preference(j);
      const heap = new C.Heap(), most = (opts.most ?? Infinity) / R; round++;
      score[s] = 0; came[s] = -1; stamp[s] = round; heap.push(h(s), s);
      let found = -1;
      while (heap.size) {
        const j = heap.pop();
        if (heap.key - h(j) > score[j] + 1e-9) continue;
        if (j === t || goal && j !== s && goal(j, cx(j), cy(j))) { found = j; break; }
        if (score[j] > most) break;
        const x = j % mx, y = (j - x) / mx, own = Number.isFinite(cost[j]) ? price(j) : 1;
        for (const [dx, dy, w] of STEPS) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= mx || yy >= my) continue;
          const q = yy * mx + xx; if (!Number.isFinite(cost[q])) continue;
          if (dx && dy && (!Number.isFinite(cost[y * mx + xx]) || !Number.isFinite(cost[yy * mx + x]))) continue;
          const g = score[j] + w * (own + price(q)) / 2;
          if (stamp[q] !== round || g < score[q] - 1e-9) { stamp[q] = round; score[q] = g; came[q] = j; heap.push(g + h(q), q); }
        }
      }
      if (found < 0) return null;
      const cells = []; for (let j = found; j >= 0; j = came[j]) cells.push(j);
      cells.reverse();
      const raw = cells.map(j => [cx(j), cy(j)]); raw[0] = from.slice();
      // A coarsened cell can contain two different exact contacts. Keep both
      // before pulling/checking the line; replacing raw[0] lost the start.
      if (!goal) { if (raw.length === 1) raw.push(to.slice()); else raw[raw.length - 1] = to.slice(); }
      // Pull the staircase of cells taut: from each point, straight on to the farthest point
      // still reachable over passable ground no dearer than the cells it replaces, then
      // soften the corners once where the softened line stays passable. Rural ways run
      // straight across open ground and bend where the ground makes them.
      // A straight stretch may cross another way's corridor or ford a stream but never run along either:
      // the price of the crossing would otherwise license a long run beside or through it.
      // On a coarsened raster one cell beside a corridor is already 15 m or more, so arriving into the network would always
      // count as running along it: there the last cell and a coarse cell before it are the arrival, not a run.
      const tail = raw[raw.length - 1], arrival = (goal||opts.junction) && R > c ? R + 2 : 0, departure=opts.junction&&R>c?R+2:0;
      const clear = (p, q) => { const len = Math.hypot(q[0] - p[0], q[1] - p[1]), steps = Math.max(1, Math.ceil(len / (R * .5))); let worst = 0, along = 0, wading = 0;
        for (let u = 0; u <= steps; u++) { const x = p[0] + (q[0] - p[0]) * u / steps, y = p[1] + (q[1] - p[1]) * u / steps, j = idx(x, y); if (j < 0 || j !== s && !Number.isFinite(cost[j])) return Infinity; if (j !== s) worst = Math.max(worst, price(j));
          along = j >= 0 && corridor[j] && price(j) !== cost[j] && !(arrival && Math.hypot(x - tail[0], y - tail[1]) <= arrival || departure && Math.hypot(x-from[0],y-from[1])<=departure) ? along + len / steps : 0; if (along > 14) return Infinity;
          wading = j >= 0 && G.water[fine(j)] ? wading + len / steps : 0; if (wading > 12) return Infinity; }
        return V.holdingsNear(holdings, p, q, 1).every(h => V.segmentClear(p, q, h.ring, .3)) && V.waterClear(F, p, q, false) && fordable(p, q) ? worst : Infinity; };
      // A ford crosses a local stream squarely: no stretch of the way lies within a stream's banks for more than
      // max(8, 3.2 × half-width + 2) m (a crossing no shallower than about 40°), exactly (a coarsened raster can miss a
      // narrow stream).
      const wetAt = (x, y, near) => { let hw = 0; for (const [a, b] of near) { const h = GM.ptSeg(x, y, a.x, a.y, b.x, b.y), w = a.hw + (b.hw - a.hw) * h.t; if (h.d < w) hw = Math.max(hw, w); } return hw; };
      const fordable = (p, q) => { const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
        const near = streams.filter(([a, b, hw]) => Math.max(a.x, b.x) + hw >= x0 && Math.min(a.x, b.x) - hw <= x1 && Math.max(a.y, b.y) + hw >= y0 && Math.min(a.y, b.y) - hw <= y1); if (!near.length) return true;
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]); let wet = 0, widest = 0;
        for (let t = 0; t <= len; t += 1) { const x = p[0] + (q[0] - p[0]) * t / (len || 1), y = p[1] + (q[1] - p[1]) * t / (len || 1), hw = wetAt(x, y, near);
          if (hw) { wet++; widest = Math.max(widest, hw); } else { wet = 0; widest = 0; } if (wet > Math.max(8, 3.2 * widest + 2)) return false; }
        return true; };
      const taut = [raw[0]];
      for (let i = 0; i < raw.length - 1;) {
        let j = raw.length - 1, local = 0; for (let k = i + 1; k <= Math.min(raw.length - 1, i + 3); k++) local = Math.max(local, cells[k] === undefined ? 0 : price(cells[k]));
        while (j > i + 1 && clear(raw[i], raw[j]) > Math.max(1.3, local * 1.15)) j--;
        taut.push(raw[j]); i = j;
      }
      const fitted=opts.straight||self.regular?taut:V.alignWay(site,taut,{maxOffset:22,clear:(a,b)=>Number.isFinite(clear(a,b)),blocked:p=>{const j=idx(...p);return j<0||!Number.isFinite(cost[j])||corridor[j]!==0;}});
      const soft = GM.chaikin(fitted, 1, false), points = soft.every((p, i) => !i || Number.isFinite(clear(soft[i - 1], p))) ? soft : fitted;
      // A route that cannot keep clear of every lot is no route: the caller plans without it.
      if (!points.every((p, i) => !i || Number.isFinite(clear(points[i - 1], p)))) return null;
      // And over the whole line: a ford split across several short stretches is still one ford.
      { let wet = 0, widest = 0; for (let i = 1; i < points.length; i++) { const p = points[i - 1], q = points[i], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        for (let t = i > 1 ? 1 : 0; t <= len; t += 1) { const x = p[0] + (q[0] - p[0]) * t / (len || 1), y = p[1] + (q[1] - p[1]) * t / (len || 1), hw = wetAt(x, y, streams);
          if (hw) { wet++; widest = Math.max(widest, hw); } else { wet = 0; widest = 0; } if (wet > Math.max(8, 3.2 * widest + 2)) return null; } } }
      return { points, end: found, metres: score[found] * R };
    }
    return Object.assign(self, { route, refresh, R, regular:!!policy.regular, cellAt: (j) => fine(j) });
  };

  // Street geometry: arc length, point and unit tangent at a distance along a polyline.
  V.line = function (points) {
    const cum = [0];
    for (let k = 1; k < points.length; k++) cum.push(cum[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
    const length = cum[cum.length - 1];
    const at = (s) => {
      s = Math.max(0, Math.min(length, s)); let k = 1; while (k < points.length - 1 && cum[k] < s) k++;
      const a = points[k - 1], b = points[k], seg = cum[k] - cum[k - 1] || 1, u = (s - cum[k - 1]) / seg, tx = (b[0] - a[0]) / seg, ty = (b[1] - a[1]) / seg;
      return { x: a[0] + (b[0] - a[0]) * u, y: a[1] + (b[1] - a[1]) * u, tx, ty };
    };
    const nearest = (x, y) => { let best = { d: Infinity, s: 0, x: points[0][0], y: points[0][1] };
      for (let k = 0; k + 1 < points.length; k++) { const p = GM.ptSeg(x, y, points[k][0], points[k][1], points[k + 1][0], points[k + 1][1]); if (p.d < best.d) best = { d: p.d, s: cum[k] + p.t * (cum[k + 1] - cum[k]), x: p.x, y: p.y }; }
      return best; };
    return { points, cum, length, at, nearest };
  };

  // Mark a route's corridor on the occupancy raster and keep which route it is.
  V.markCorridor = function (site, occ, owner, route, id) {
    const hw = V.halfWidth(route) + 1, p = route.points;
    for (let k = 0; k + 1 < p.length; k++) V.cellsNearSegment(site.G, p[k][0], p[k][1], p[k + 1][0], p[k + 1][1], hw, (i) => { if (occ[i] === 0 || occ[i] === V.ROUTE) { occ[i] = V.ROUTE; if (!owner[i]) owner[i] = id; } });
  };

  // Whether a whole line crosses local streams only as fords: no stretch within a stream's banks longer than
  // max(8, 3.2 × half-width + 2) m. The router keeps to it; a line snapped onto the network afterwards is tested again.
  V.fordableLine = function (F, points) {
    const streams = []; F.channels.forEach((ch, j) => { if (!F.watercourses[j].inherited) for (let k = 0; k + 1 < ch.length; k++) streams.push([ch[k], ch[k + 1]]); });
    let wet = 0, widest = 0;
    for (let i = 1; i < points.length; i++) { const p = points[i - 1], q = points[i], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (let t = i > 1 ? 1 : 0; t <= len; t += 1) { const x = p[0] + (q[0] - p[0]) * t / (len || 1), y = p[1] + (q[1] - p[1]) * t / (len || 1); let hw = 0;
        for (const [a, b] of streams) { const h = GM.ptSeg(x, y, a.x, a.y, b.x, b.y), w = a.hw + (b.hw - a.hw) * h.t; if (h.d < w) hw = Math.max(hw, w); }
        if (hw) { wet++; widest = Math.max(widest, hw); } else { wet = 0; widest = 0; } if (wet > Math.max(8, 3.2 * widest + 2)) return false; } }
    return true;
  };
  // Whether a new way would run alongside an existing one: the measure of the structural check No doubled ways (centre-lines
  // closer than their half-widths and 1.5 m for more than 12 m, away from 10 m of the new way's ends), so a way that would
  // fail it is never laid.
  V.runsAlong = function (points, cls, routes, options={}) {
    const L = V.line(points), hw = V.halfWidth(typeof cls==='string'?{class:cls}:cls), lines = routes.map(r => ({ L: V.line(r.points), hw: V.halfWidth(r) })), a = points[0], b = points[points.length - 1];
    // The way may not fold back beside itself either: a part of it more than 30 m away along it counts as another way.
    const self = (p, s) => { for (let k = 0; k + 1 < points.length; k++) { if (L.cum[k + 1] > s - 30 && L.cum[k] < s + 30) continue; if (GM.ptSeg(p.x, p.y, ...points[k], ...points[k + 1]).d < 2 * hw + 1.5) return true; } return false; };
    let run = 0;
    for (let s = 0; s <= L.length; s += 2) { const p = L.at(s);
      if (options.start!==false&&Math.hypot(p.x - a[0], p.y - a[1]) < 10 || options.end!==false&&Math.hypot(p.x - b[0], p.y - b[1]) < 10) { run = 0; continue; }
      run = lines.some(o => o.L.nearest(p.x, p.y).d < hw + o.hw + 1.5) || self(p, s) ? run + 2 : 0; if (run > 12) return true; }
    return false;
  };
  // Where a proposed way would run beside the network, by the structural check's own exact measure on the real graph
  // (junctions and their end allowances included): the doubled stretch in metres along the way, or null.
  V.doubledSpan = function (P, points, cls) {
    const probe = { class: cls, points, seq: P.seq + 1 }, g = V.routeGraph([...P.routes, probe], P.site.F), byId = new Map(g.sections.map(s => [s.id, s])), L = V.line(points);
    let from = Infinity, to = -Infinity;
    for (const d of V.doubledWays({ nodes: g.nodes, routes: g.sections })) {
      const pair = [byId.get(d.a), byId.get(d.b)], own = pair.find(s => s.plans.has(probe.seq)), other = pair.find(s => s !== own); if (!own || !other) continue;
      const O = V.line(other.points), S = V.line(own.points), reach = V.halfWidth(own) + V.halfWidth(other) + 1.5;
      for (let s = 0; s <= S.length; s += 2) { const p = S.at(s); if (O.nearest(p.x, p.y).d < reach) { const q = L.nearest(p.x, p.y).s; from = Math.min(from, q); to = Math.max(to, q); } }
    }
    return to > from ? [from, to] : null;
  };
  // Join the end of a routed line exactly onto the nearest existing route, so the graph meets it
  // at a real junction rather than leaving a floating end. The routed end lies in that route's
  // corridor, so the joining step is a short one inside the corridor: it is added, never swung.
  V.snapEnd = function (points, routes, atStart) {
    const end = atStart ? points[0] : points[points.length - 1];
    let best = null;
    for (const r of routes) { const q = V.line(r.points).nearest(end[0], end[1]); if (!best || q.d < best.d) best = q; }
    if (!best || best.d > 12) return points;
    const out = points.map(p => p.slice()), joint = [best.x, best.y];
    // Within the graph's junction tolerance the end moves onto the route (a negligible move that would otherwise
    // leave two junctions centimetres apart); farther, the joining step is added.
    if (best.d < 1.5) out[atStart ? 0 : out.length - 1] = joint; else if (atStart) out.unshift(joint); else out.push(joint);
    return out;
  };

  // The planar graph of every route, read back as stored sections between nodes. Sections
  // break where the class or the inherited road changes and at every junction or end.
  V.routeGraph = function (routes, F) {
    const g = new C.Graph(40), order = (r) => V.ROUTE_CLASSES.indexOf(r.class);
    for (const r of [...routes].sort((a, b) => order(a) - order(b) || a.seq - b.seq))
      for (let k = 0; k + 1 < r.points.length; k++) g.insertSegment(r.points[k][0], r.points[k][1], r.points[k + 1][0], r.points[k + 1][1], { kind: r.class, road: r.road ?? '', roadClass: r.roadClass ?? '', local:r.class==='road'&&!!r.approach, plan: r.seq }, 1.5);
    // Legacy metre-scale endpoint snapping can bend an inserted edge past a
    // nearby junction. Its arranger's `via` branch then skips a second real
    // intersection. Complete that arrangement at EXACT intersections, sharing
    // one node and retaining both geometries/classes/lineages. This is generation
    // topology, never a load-time repair or movement of a checked way. City's
    // graph implementation and its accepted precision policy remain untouched.
    for(let k=0;k<g.edges.length;k++){
      const e=g.edges[k];if(e.dead)continue;const a=g.nodes[e.a],b=g.nodes[e.b];
      for(const f of g.query(a.x,a.y,b.x,b.y)){
        if(f.dead||e===f||e.a===f.a||e.a===f.b||e.b===f.a||e.b===f.b)continue;
        const c=g.nodes[f.a],d=g.nodes[f.b],h=GM.segInt(a.x,a.y,b.x,b.y,c.x,c.y,d.x,d.y);
        if(!h||h.t<=1e-6||h.t>=1-1e-6||h.u<=1e-6||h.u>=1-1e-6)continue;
        const node=g.addNode(h.x,h.y),ea=g.attrsOf(e),fa=g.attrsOf(f);g.removeEdge(e);g.removeEdge(f);
        g.addEdge(e.a,node.id,ea);g.addEdge(node.id,e.b,ea);g.addEdge(f.a,node.id,fa);g.addEdge(node.id,f.b,fa);break;
      }
    }
    const live = g.live(), same = (e, f) => e.kind === f.kind && e.road === f.road && e.local===f.local;
    const stop = (N) => N.e.length !== 2 || !same(N.e[0], N.e[1]);
    const ids = new Map(), node = (N) => { if (!ids.has(N.id)) ids.set(N.id, { id: 'vn-' + (ids.size + 1), p: [N.x, N.y], degree: N.e.length }); return ids.get(N.id).id; };
    const walked = new Set(), sections = [];
    const walk = (start, e) => {
      const pts = [[g.nodes[start].x, g.nodes[start].y]], first = e, plans = new Set(); let at = start, edge = e;
      for (;;) {
        walked.add(edge.id); plans.add(edge.plan); const to = edge.a === at ? edge.b : edge.a, N = g.nodes[to]; pts.push([N.x, N.y]); at = to;
        if (stop(N)) break;
        const next = N.e[0] === edge ? N.e[1] : N.e[0]; if (walked.has(next.id)) break; edge = next;
      }
      const section = { id: 'vr-' + (sections.length + 1), class: first.kind, ...(first.road ? { road: first.road, roadClass: first.roadClass } : {}), ...(first.local?{local:true}:{}), a: node(g.nodes[start]), b: node(g.nodes[at]), points: pts };
      // Which planned routes the section carries: transient, for binding holdings to it.
      Object.defineProperty(section, 'plans', { value: plans, enumerable: false }); sections.push(section);
    };
    const starts = g.nodes.filter(N => N.e.length && stop(N));
    for (const N of starts) for (const e of N.e) if (!walked.has(e.id)) walk(N.id, e);
    // Closed loops without a junction: start anywhere on them.
    for (const e of live) if (!walked.has(e.id)) walk(e.a, e);
    const nodes = [...ids.values()];
    const edge = (p) => Math.min(p[0], F.W - p[0], p[1], F.H - p[1]) < 1;
    for (const nd of nodes) nd.role = edge(nd.p) && sections.some(s => s.class === 'road' && (s.a === nd.id || s.b === nd.id)) ? 'entrance' : nd.degree === 1 ? 'end' : nd.degree >= 3 ? 'junction' : 'joint';
    return { nodes: nodes.map(({ id, p, role }) => ({ id, p, role })), sections, graph: g };
  };
})();
