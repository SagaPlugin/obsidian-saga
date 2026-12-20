import { mount, unmount } from 'svelte';
import type SagaPlugin from '../main';
import { narrativeLensOwnerPresetScope } from '../binder/narrative-lens-presets';
import type { NarrativeLensTarget } from '../binder/narrative-lens-controller';
import NarrativeLensDialog from '../components/narrativelens.svelte';

/** What a Timeline hands the filter dialog; whose presets it offers follows from the Timeline's owner. */
export type TimelineFilterTarget = Omit<NarrativeLensTarget, 'presetScope'>;

/**
 * Opens the narrative lens dialog over a Timeline's events, with the presets of the project or Series it shows (which
 * need not be active). Returns the close; `onclose` reports the dialog's own closing, with whether to restore focus.
 */
export function openTimelineFilter(plugin: SagaPlugin, host: HTMLElement, anchor: HTMLElement, owner: { kind: 'project' | 'series'; id: string },
	target: TimelineFilterTarget, onclose: (focus: boolean) => void): () => void {
	const presetScope = narrativeLensOwnerPresetScope(plugin.settings, owner);
	// Delegated, not copied: the applied query is read live, for the dialog's Clear button.
	const scoped: NarrativeLensTarget = Object.assign(Object.create(target) as TimelineFilterTarget, { presetScope });
	const dialog: Record<string, unknown> = mount(NarrativeLensDialog, { target: host, props: { controller: plugin.narrativeLens, anchor, onclose, target: scoped } });
	return () => { void unmount(dialog); };
}
