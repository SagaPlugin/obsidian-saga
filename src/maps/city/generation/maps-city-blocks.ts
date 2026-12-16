/** Physical coordinates shared by City, countryside and projection geometry. */
export type Km = readonly [number, number];
/** Growth context of a stored structural face. It never selects another street planner in a reader. */
export const NEIGHBOURHOOD_STYLES = ['organic', 'ordered', 'planned'] as const;
export type NeighbourhoodStyle = typeof NEIGHBOURHOOD_STYLES[number];
