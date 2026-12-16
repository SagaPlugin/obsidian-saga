/** Tarjan components identify contradictory Time/order cycles once per input/axis.
 * A component is never broken by record, title, path, timestamp or ID order. */
export function chronologyCycles(order: readonly (readonly (-1 | 0 | 1 | null)[])[]): number[][] {
	let next = 0;
	const indexes = order.map(() => -1), lows = [...indexes], stack: number[] = [], active = new Set<number>(), cycles: number[][] = [];
	const visit = (i: number) => {
		indexes[i] = lows[i] = next++; stack.push(i); active.add(i);
		for (let j = 0; j < order.length; j++) if (order[i]![j] === -1) {
			if (indexes[j] === -1) { visit(j); lows[i] = Math.min(lows[i], lows[j]!); }
			else if (active.has(j)) lows[i] = Math.min(lows[i], indexes[j]!);
		}
		if (lows[i] !== indexes[i]) return;
		const group: number[] = []; let j: number;
		do { j = stack.pop()!; active.delete(j); group.push(j); } while (j !== i);
		if (group.length > 1) cycles.push(group);
	};
	for (let i = 0; i < order.length; i++) if (indexes[i] === -1) visit(i);
	return cycles;
}
