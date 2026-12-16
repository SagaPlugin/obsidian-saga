import type { ImageMapDocument } from './maps-image-model';
import type { MapPoint } from '../maps-model';
import type { SpatialPosition } from '../rendering/maps-projection';
import type { TimelineJourney, JourneyPath } from '../timeline/maps-timeline-journeys';
import { imagePathLength } from './maps-image-calibration';
import { readTravelAssignments, travelLink, type ImageTravelAssignment } from '../../timeline/timeline-travel';
import { hash } from '../maps-primitives';
import { imagePixelDistance } from './maps-image-model';

function projectionStamp(doc: ImageMapDocument, from: SpatialPosition, to: SpatialPosition): string {
	return hash(JSON.stringify(['image-path-1', doc.mapId, doc.owner, doc.scale, doc.settlement, doc.image.id, doc.image.sha256, doc.image.width, doc.image.height,
		from.objectId, from.point, to.objectId, to.point])).toString(16).padStart(8, '0');
}
export function imageJourneyEndpoints(doc: ImageMapDocument, from: SpatialPosition, to: SpatialPosition): boolean {
	return [from, to].every(position => position.status === 'resolved' && !position.hierarchical && !position.area && !!position.point && !!position.objectId
		&& doc.objects.some(object => object.id === position.objectId && object.placementState === 'pinned' && !object.needsAttention && object.geometry?.type === 'point'
			&& object.geometry.point[0] === position.point![0] && object.geometry.point[1] === position.point![1]));
}
export function imageJourneyAssignment(doc: ImageMapDocument, journey: TimelineJourney, points: readonly MapPoint[]): ImageTravelAssignment {
	if (!journey.assignable || !journey.character.path || !journey.source.location?.path || !journey.destination.location?.path || !imageJourneyEndpoints(doc, journey.from, journey.to)) throw new Error('Image journeys need two uniquely consecutive confirmed Events at accepted direct pins.');
	if (!points.length || points[0]![0] !== journey.from.point![0] || points[0]![1] !== journey.from.point![1]
		|| points.at(-1)![0] !== journey.to.point![0] || points.at(-1)![1] !== journey.to.point![1]) throw new Error('Journey endpoints are fixed to their accepted pins.');
	const assignment: ImageTravelAssignment = { version: 4, kind: 'image-path', mapId: doc.mapId, owner: { ...doc.owner },
		character: travelLink(journey.character.path), source: travelLink(journey.source.path), sourceLocation: travelLink(journey.source.location.path), destinationLocation: travelLink(journey.destination.location.path),
		sourceAsset: { id: doc.image.id, sha256: doc.image.sha256, width: doc.image.width, height: doc.image.height },
		fromObject: journey.from.objectId!, toObject: journey.to.objectId!, projection: projectionStamp(doc, journey.from, journey.to), points: points.map(p => [...p]) };
	if (readTravelAssignments([assignment]).error) throw new Error('Image journey points need repair.'); return assignment;
}
export function assignedImageJourney(doc: ImageMapDocument, from: SpatialPosition, to: SpatialPosition, assignment: ImageTravelAssignment, available: boolean): JourneyPath {
	const review = (reason: string): JourneyPath => ({ status: 'needs-review', points: [], edges: [], reason: `Needs review: ${reason}` });
	if (readTravelAssignments([assignment]).error) return review('invalid image journey metadata.');
	if (!available) return review('the source image is missing, inaccessible or unverified. Relink it before replay.');
	if (assignment.mapId !== doc.mapId || assignment.owner.kind !== doc.owner.kind || assignment.owner.id !== doc.owner.id) return review('map ownership changed.');
	if (assignment.sourceAsset.id !== doc.image.id || assignment.sourceAsset.sha256 !== doc.image.sha256 || assignment.sourceAsset.width !== doc.image.width || assignment.sourceAsset.height !== doc.image.height) return review('the source artwork changed. Review alignment and edit the assigned route.');
	if (!imageJourneyEndpoints(doc, from, to) || assignment.fromObject !== from.objectId || assignment.toObject !== to.objectId || assignment.projection !== projectionStamp(doc, from, to)) return review('an endpoint pin changed or needs acceptance.');
	if (assignment.points[0]![0] !== from.point![0] || assignment.points[0]![1] !== from.point![1] || assignment.points.at(-1)![0] !== to.point![0] || assignment.points.at(-1)![1] !== to.point![1]) return review('the fixed endpoints no longer agree with the accepted pins.');
	const length = imagePathLength(doc, assignment.points, available);
	const drawingLength = assignment.points.slice(1).reduce((sum, p, i) => sum + imagePixelDistance(doc.image, assignment.points[i]!, p), 0);
	return { status: 'routed', points: assignment.points.map(p => [...p]), edges: [], drawingLength, ...(length === null ? {} : { lengthKm: length }), reason: `Manually authored image path.${length === null ? ' Not calibrated.' : ' Distance is drawn map-scale length.'} No road is inferred.` };
}
