declare module '*.svelte' {
    import type { Component } from 'svelte';
    // Components here take context/props they type themselves; exports are read by name and narrowed by callers.
    const component: Component<Record<string, unknown>, Record<string, unknown>, string>;
    export default component;
}