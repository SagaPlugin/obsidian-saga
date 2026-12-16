/** esbuild's text loader: the Atlas adopts MapLibre's stylesheet per window, only while an Atlas is shown. */
declare module '*.css' {
	const text: string;
	export default text;
}
