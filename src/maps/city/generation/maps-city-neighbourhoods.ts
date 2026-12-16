import type { MapPoint } from '../../maps-model';
import type { CityProfile } from '../maps-city-profile';
import type { Km } from './maps-city-blocks';
import { random } from '../../maps-primitives';
import { inside, signedArea, type Checkpoint } from '../../landscape/maps-v2-mesh';
import { streetArrangement, streetGrowthAreas, type StreetLine } from './maps-city-streets';
interface AccessPlan {
    key: string;
    W: number;
    H: number;
    radius: number;
    spacing: number;
    heart: Km;
    centres: readonly Km[];
    profile: CityProfile;
    population: number;
    bearing: number;
    lines: StreetLine[];
    banks: readonly Km[][];
    dry(p: Km): boolean;
    height(p: Km): number;
    checkpoint: Checkpoint;
}
/** Growth areas are framed by actual connected routes, never nearest-centre territories.
 * Infill ends exactly on their streets. This is a street planner, not recursive block subdivision. */
export async function planUrbanAccess(plan: AccessPlan): Promise<void> {
    const { W, H, radius: R, spacing, heart, centres, profile, population, bearing, lines, checkpoint } = plan;
    // One repeatable survey per draw. Adjacent quarters share its frontage phase;
    // a reroll/second attempt changes property spacing without random street bends.
    const draw=random(`${plan.key}:access`),surveyScale=.94+draw()*.12,surveyPhase=draw()*Math.PI*2;
    let infill = false;
    const distance = (a: Km, b: Km) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const addDry = (points: Km[], kind: StreetLine['kind'] = 'street'): void => {
        let run: Km[] = [];
        const flush = () => {
            if (run.length > 1)
                lines.push({ points: run, kind, ...(!infill ? { structural: true } : {}) });
            run = [];
        };
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1]!, b = points[i]!, steps = Math.max(1, Math.ceil(distance(a, b) / (spacing * .3)));
            for (let j = 0; j < steps; j++) {
                const p: Km = [a[0] + (b[0] - a[0]) * j / steps, a[1] + (b[1] - a[1]) * j / steps];
                const q: Km = [a[0] + (b[0] - a[0]) * (j + 1) / steps, a[1] + (b[1] - a[1]) * (j + 1) / steps];
                if (plan.dry(p) && plan.dry(q)) {
                    if (!run.length)
                        run.push(p, q);
                    else if (j === 0)
                        run.push(q);
                    else
                        run[run.length - 1] = q;
                }
                else {
                    const fromDry = plan.dry(p), toDry = plan.dry(q);
                    if (fromDry !== toDry) {
                        // Reach the actual dry edge instead of discarding a whole sample.
                        // Otherwise perimeter streets stop before their bank-street junctions.
                        let low = 0, high = 1;
                        for (let n = 0; n < 18; n++) {
                            const t = (low + high) / 2, at: Km = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
                            if (plan.dry(at) === fromDry)
                                low = t;
                            else
                                high = t;
                        }
                        const t = fromDry ? low : high, edge: Km = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
                        if (fromDry) {
                            if (!run.length)
                                run.push(p);
                            run.push(edge);
                            flush();
                        }
                        else {
                            flush();
                            run.push(edge, q);
                        }
                    }
                    else
                        flush();
                }
            }
        }
        flush();
    };
    // A planning extent, not a circular perimeter street. Streets and the amount of
    // accessible occupied ground determine the eventual edge. The long axis follows
    // the founding approach (or waterfront); secondary centres extend that ground.
    const sx = Math.cos(bearing), sy = Math.sin(bearing);
    const local = (p: Km): Km => [(p[0]-heart[0])*sx+(p[1]-heart[1])*sy, -(p[0]-heart[0])*sy+(p[1]-heart[1])*sx];
    const world = (u: number,v: number): Km => [heart[0]+sx*u-sy*v,heart[1]+sy*u+sx*v];
    const origins = centres.map(local), length = R * (profile.pattern === 'waterfront' ? 2 : 1.85);
    const u0 = Math.min(-length,...origins.map(p=>p[0]-R*.5)), u1 = Math.max(length,...origins.map(p=>p[0]+R*.5));
    const v0 = Math.min(-R*1.35,...origins.map(p=>p[1]-R*.6)), v1 = Math.max(R*1.35,...origins.map(p=>p[1]+R*.6));
    const edge: Km[] = [[u0,v0+R*.25],[u0+R*.4,v0],[u1-R*.3,v0],[u1,v0+R*.4],[u1,v1-R*.25],[u1-R*.45,v1],[u0+R*.3,v1],[u0,v1-R*.4]].map(p=>world(p[0]!,p[1]!));
    const coreRadius = Math.min(R*.4,spacing*5);
    // Temporary outer boundary closes the planning faces. It is outside the
    // population-led occupied ground and disappears with unoccupied local plans.
    addDry([...edge,edge[0]!]);
    // Two continuous cross-town collectors, aligned with the founding approach,
    // provide alternatives to the market. No centre rays or concentric circuits.
    if (population >= 5000) for (const v of [-R*.32,R*.38])
        addInside([world(u0,v),world(u1,v)],edge,'street');
    for (const bank of plan.banks) {
        addInside(bank, edge, 'street');
        await checkpoint();
    }
    await checkpoint();
    // The planning envelope may cross water. Keep it closed for partitioning only;
    // actual access still clips to dry ground. Otherwise one wet perimeter gap
    // deletes an entire bank's infill before its streets have even been considered.
    const skeleton: StreetLine[] = [...lines.filter(line => !line.reserved),{kind:'street',points:[...edge,edge[0]!]}];
    const frame = await streetArrangement(skeleton, W, H, spacing, checkpoint);
    infill = true;
    const physical = (face: readonly number[]): MapPoint[] => face.map(n => [frame.points[n]![0] * W, frame.points[n]![1] * H]);
    const quarters = streetGrowthAreas(frame, W, H).map(face => ({ nodes: face.outer, outer: physical(face.outer), holes: face.holes.map(physical) }));
    const arterial = new Map(frame.edges.filter(e=>skeleton[e.line]!.kind==='main'||skeleton[e.line]!.kind==='road').map(e=>[e.a<e.b?`${e.a}:${e.b}`:`${e.b}:${e.a}`,e]));
    /** Exact intersections with the already accepted public boundary: end junctions are real, including concave quarters. */
    function addInside(points: Km[], ring: readonly Km[], kind: StreetLine['kind'], holes: readonly Km[][] = []): void {
        let run: Km[] = [];
        const flush = () => {
            if (run.length > 1) {
                if (infill && ring !== edge)
                    addInside(run, edge, kind);
                else
                    addDry(run, kind);
            }
            run = [];
        };
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1]!, b = points[i]!, dx = b[0] - a[0], dy = b[1] - a[1], cuts = [0, 1];
            for (const boundary of [ring, ...holes])
                for (let k = 0; k < boundary.length; k++) {
                    const p = boundary[k]!, q = boundary[(k + 1) % boundary.length]!, ex = q[0] - p[0], ey = q[1] - p[1], den = dx * ey - dy * ex;
                    if (Math.abs(den) < 1e-12)
                        continue;
                    const rx = p[0] - a[0], ry = p[1] - a[1], u = (rx * ey - ry * ex) / den, v = (rx * dy - ry * dx) / den;
                    if (u > 0 && u < 1 && v >= 0 && v <= 1)
                        cuts.push(u);
                }
            const sorted = [...new Set(cuts)].sort((a, b) => a - b), at = (u: number): Km => [a[0] + dx * u, a[1] + dy * u];
            for (let k = 1; k < sorted.length; k++) {
                const u = sorted[k - 1]!, v = sorted[k]!;
                if (inside(at((u + v) / 2) as MapPoint, ring as MapPoint[]) && !holes.some(h => inside(at((u + v) / 2) as MapPoint, h as MapPoint[]))) {
                    if (!run.length)
                        run.push(at(u));
                    run.push(at(v));
                }
                else
                    flush();
            }
        }
        flush();
    }
    for (let quarter = 0; quarter < quarters.length; quarter++) {
        const { outer: ring, holes } = quarters[quarter]!, size = signedArea(ring) + holes.reduce((sum, h) => sum + signedArea(h), 0);
        if (size < spacing * spacing * 2)
            continue;
        const mid: Km = [ring.reduce((sum, p) => sum + p[0], 0) / ring.length, ring.reduce((sum, p) => sum + p[1], 0) / ring.length];
        // A public quarter may extend beyond the expansion edge or straddle bad
        // ground. Its mean point cannot reject all of its habitable interior.
        // Plan over its bounds and clip each access line to both real boundaries.
        if (Math.max(...ring.map(p => p[0])) < Math.min(...edge.map(p => p[0])) || Math.min(...ring.map(p => p[0])) > Math.max(...edge.map(p => p[0])) || Math.max(...ring.map(p => p[1])) < Math.min(...edge.map(p => p[1])) || Math.min(...ring.map(p => p[1])) > Math.max(...edge.map(p => p[1])))
            continue;
        const old = distance(mid, heart) < coreRadius * 1.3 && profile.age !== 'young';
        {
            // Most expansions follow their approach; only selected later quarters are planned.
            const episode = centres.findIndex(c => distance(c,mid) === Math.min(...centres.map(p=>distance(p,mid))));
            const planned = profile.pattern === 'planned' || profile.growth === 'planned' || population >= 40000 && profile.growth === 'mixed' && episode > 0 && episode % 2 === 0;
            // Older frontage follows the principal street which actually bounds
            // its quarter. Later planned ground retains the settlement survey.
            // No radial angle from an arbitrary sector midpoint is introduced.
            let approach = bearing, frontage = 0;
            const nodes=quarters[quarter]!.nodes;
            for(let i=0;i<nodes.length;i++){
                const a=nodes[i]!,b=nodes[(i+1)%nodes.length]!,key=a<b?`${a}:${b}`:`${b}:${a}`;
                if(!arterial.has(key))continue;
                const p=ring[i]!,q=ring[(i+1)%ring.length]!,length=distance(p,q);
                if(length>frontage){frontage=length;approach=Math.atan2(q[1]-p[1],q[0]-p[0]);}
            }
            // Opposite directions and perpendicular frontages describe the same
            // local street family. Keep transitions within a quarter turn.
            approach=bearing+Math.atan2(Math.sin(4*(approach-bearing)),Math.cos(4*(approach-bearing)))/4;
            if(planned)approach=bearing;
            const slopeX = plan.height([mid[0] + spacing, mid[1]]) - plan.height([mid[0] - spacing, mid[1]]), slopeY = plan.height([mid[0], mid[1] + spacing]) - plan.height([mid[0], mid[1] - spacing]);
            const contour = Math.atan2(slopeY, slopeX) + Math.PI / 2;
            const delta = Math.atan2(Math.sin(2*(contour-approach)),Math.cos(2*(contour-approach)))/2;
            const angle = approach + (!planned && Math.hypot(slopeX,slopeY)>.015 ? Math.max(-.2,Math.min(.2,delta)) : 0);
            const sx = Math.cos(angle), sy = Math.sin(angle), pitch = spacing * surveyScale * (old ? .72 : planned ? 1.2 : 1);
            const origin = heart;
            const bounds = ring.map(p => [(p[0] - origin[0]) * sx + (p[1] - origin[1]) * sy, -(p[0] - origin[0]) * sy + (p[1] - origin[1]) * sx]);
            const u0 = Math.min(...bounds.map(p => p[0]!)) - pitch, u1 = Math.max(...bounds.map(p => p[0]!)) + pitch, v0 = Math.min(...bounds.map(p => p[1]!)) - pitch, v1 = Math.max(...bounds.map(p => p[1]!)) + pitch;
            const bend = planned ? 0 : spacing * .3, at = (u: number, v: number): Km => [origin[0] + sx*u-sy*v, origin[1]+sy*u+sx*v+bend*Math.sin(u/(R*.55)+v/(R*1.6))];
            const rows: number[] = [];
            // Join the actual sampled street, rather than its analytic curve. An
            // analytic endpoint can miss a chord and leave every cross lane dangling.
            const rowPoint = (u: number, v: number): Km => {
                const t = (u - u0) / (u1 - u0) * 6, i = Math.max(0, Math.min(5, Math.floor(t))), a = at(u0 + (u1 - u0) * i / 6, v), b = at(u0 + (u1 - u0) * (i + 1) / 6, v);
                return [a[0] + (b[0] - a[0]) * (t - i), a[1] + (b[1] - a[1]) * (t - i)];
            };
            for (let row = Math.floor(v0/pitch); row*pitch <= v1; row++) {
                const v = row*pitch + .15*pitch*Math.sin(surveyPhase) + (planned ? 0 : .14*pitch*Math.sin(row*2.31+surveyPhase));
                rows.push(v);
                addInside(Array.from({ length: 7 }, (_, i) => at(u0 + (u1 - u0) * i / 6, v)), ring, 'street', holes);
                await checkpoint();
            }
            for (let j = 0; j + 1 < rows.length; j++) {
                const gap = pitch * (planned ? 1.8 : 1.7 + .3*Math.sin(rows[j]!/pitch)), shift = planned ? 0 : (Math.round(rows[j]!/pitch)%2 ? .45 : 0)*gap;
                for (let u = Math.floor(u0/gap)*gap + shift; u <= u1; u += gap)
                    addInside([rowPoint(u, rows[j]!), rowPoint(u + (planned ? 0 : .18 * pitch), rows[j + 1]!)], ring, 'lane', holes);
                await checkpoint();
            }
        }
        await checkpoint();
    }
}
