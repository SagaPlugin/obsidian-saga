import type { VillageLayer, VillageLivelihood, VillageRecord } from './maps-village';

/** Worldbuilding suggestions, not resident facts. A stable weighted allocation
 * sums to the suggested workforce without consuming a generation RNG stream. */
const PROFESSIONS: Record<VillageLivelihood, Record<string, number>> = {
	agriculture:{Farmers:62,Herders:10,Woodworkers:5,Craftspeople:9,Traders:5,Services:9},
	pastoral:{Herders:55,Farmers:18,Woodworkers:4,Craftspeople:9,Traders:5,Services:9},
	fishing:{Fishers:48,Farmers:20,Boatbuilders:7,Craftspeople:9,Traders:7,Services:9},
	forestry:{Woodworkers:45,Farmers:24,Herders:6,Craftspeople:10,Traders:6,Services:9},
	mining:{Miners:43,Farmers:24,Metalworkers:12,Craftspeople:7,Traders:5,Services:9},
	trade:{Traders:28,Farmers:27,Craftspeople:20,Carriers:12,Services:13},
	religious:{Clergy:25,Farmers:37,Craftspeople:15,Traders:7,Services:16},
	mixed:{Farmers:38,Herders:12,Woodworkers:10,Craftspeople:17,Traders:12,Services:11},
};
export function villageStatistics(record: VillageRecord, layer?: VillageLayer | null) {
	const population=record.population.value, workforce=Math.round(population*.48), primary=record.profile.livelihood ?? 'agriculture';
	const weights={...PROFESSIONS[primary]},supporting=record.profile.supporting;
	if(supporting) { for(const key of Object.keys(weights))weights[key]=(weights[key]??0)*.8; for(const [key,n]of Object.entries(PROFESSIONS[supporting]))weights[key]=(weights[key]??0)+n*.2; }
	const rows=Object.entries(weights).map(([name,weight])=>({name,exact:workforce*weight/100,count:Math.floor(workforce*weight/100)}));
	let rest=workforce-rows.reduce((n,r)=>n+r.count,0);
	for(const row of [...rows].sort((a,b)=>(b.exact-b.count)-(a.exact-a.count)||a.name.localeCompare(b.name)))if(rest-->0)row.count++;
	return {population,households:Math.max(2,Math.round(population/4.6)),workforce,
		professions:rows.map(r=>({name:r.name,count:r.count})),
		...(layer ? {generated:{population:layer.demand.population,housed:[...layer.structure.holdings,...layer.structure.sites].reduce((n,u)=>n+u.households,0),
			clusters:layer.structure.clusters.length,holdings:layer.structure.holdings.length,sharedSites:layer.structure.sites.length,
			landUse:layer.structure.landUse.reduce<Record<string,number>>((counts,u)=>{counts[u.use]=(counts[u.use]??0)+u.areas.reduce((n,a)=>n+area(a.outer)-a.holes.reduce((sum,h)=>sum+area(h),0),0)/10000;return counts;},{})}} : {})};
}
function area(r: readonly (readonly [number,number])[]):number { return Math.abs(r.reduce((n,p,i)=>{const q=r[(i+1)%r.length]!;return n+p[0]*q[1]-q[0]*p[1];},0))/2; }
