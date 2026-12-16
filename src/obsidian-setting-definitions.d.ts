/**
 * Obsidian 1.13+ declarative settings API, as declared by the official 1.14.4 typings, limited to the
 * members Saga uses (render definitions inside a group; see `core/settings.ts`). The installed `obsidian`
 * typings stay at 1.12.3 because newer typings peer-require newer CodeMirror packages than the versions
 * Saga pins for its bundled editors. Remove this file when the typings are upgraded; the duplicate
 * declarations then fail to compile instead of silently diverging.
 */
import type { Setting, SettingGroup } from 'obsidian';

declare module 'obsidian' {
	interface SettingTab {
		/**
		 * Setting definitions for rendering and search indexing. A non-empty result makes Obsidian render the
		 * tab from the definitions and skip `display()`. Called by `update()`, including once when the tab is
		 * added for search indexing.
		 * @since 1.13.0
		 */
		getSettingDefinitions(): SettingDefinitionItem[];
		/**
		 * Stores the result of `getSettingDefinitions()` for rendering and search indexing, refreshes search
		 * and re-renders the tab when it is open.
		 * @since 1.13.0
		 */
		update(): void;
	}

	/** @since 1.13.0 */
	interface SettingDefinitionBase {
		/** Display name, used for rendering and search. */
		name: string;
		/** Description; used for rendering and search. */
		desc?: string | DocumentFragment;
		/** Additional search terms. */
		aliases?: string[];
	}

	/** @since 1.13.0 */
	interface SettingDefinitionRender extends SettingDefinitionBase {
		control?: never;
		action?: never;
		/** Renders the setting row imperatively. May return a cleanup function, invoked before the row is torn down. */
		render: (setting: Setting, group: SettingGroup) => void | (() => void);
	}

	/** A group of settings rendered under an optional shared heading. @since 1.13.0 */
	interface SettingDefinitionGroup {
		type: 'group';
		heading?: string;
		/** CSS classes added to the group element. */
		cls?: string;
		items?: SettingDefinitionRender[];
	}

	/** The subset of Obsidian's `SettingDefinitionItem` union that Saga returns. @since 1.13.0 */
	type SettingDefinitionItem = SettingDefinitionRender | SettingDefinitionGroup;
}
