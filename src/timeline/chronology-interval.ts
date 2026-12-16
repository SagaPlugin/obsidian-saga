import type { ChronologyEvent, NarrativeScope } from './timeline-chronology';

/** Numeric interval evidence. Consumers choose whether a named day phase has a numeric cursor boundary. */
export function chronologyIntervalAt(scope: NarrativeScope, item: ChronologyEvent, at: number, before: boolean, exactTime: boolean): 'applicable' | 'pending' | 'future' {
	if (exactTime && scope.precision === 'day' && item.event.dayPart !== null) {
		const point = scope.start + item.event.dayPart;
		return point < at || point === at && before ? 'applicable' : point === at ? 'pending' : 'future';
	}
	return scope.end <= at ? 'applicable' : scope.start <= at ? 'pending' : 'future';
}
