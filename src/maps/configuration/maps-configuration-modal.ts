import { displayTooltip, Modal, Notice, Setting, setIcon, setTooltip, type App } from 'obsidian';

/** The Map configuration dialog: one shell for every procedural map's settings (recipe, City profile, Village parameters,
 * a standalone settlement's ground), for an existing map and before creation alike. A header names the map, categories on
 * the left choose the section on the right, and a footer stays visible. Configure → Review → Apply: the review states what
 * accepting changes, and nothing is written by the dialog itself. Its callers own the drafts and say what Apply does. */

export interface ConfigurationSection {
	id: string; label: string; icon: string;
	/** Draws the section. `signal` aborts when the dialog redraws or closes, for work a section starts asynchronously. */
	render(el: HTMLElement, signal: AbortSignal): void;
	/** Drawn only while shown, such as derived statistics. Other sections are drawn on every redraw and hidden when not shown. */
	lazy?: boolean;
	/** Draw this section's unprotected settings again, in the draft only. Absent: nothing here to randomize. */
	randomize?(): void;
}
export interface ConfigurationReview {
	/** One line per changed value. */ changes: readonly string[];
	/** What accepting does: layers made stale or regenerated, frames, saved settings. */ effects: readonly string[];
	/** Why it cannot be accepted as it is. */ issues: readonly string[];
}
export interface ConfigurationAction { label: string; cta?: boolean; /** Why it is unavailable, if it is. */ disabled?: string; run(): void; }
export interface ConfigurationSpec {
	/** The map's name, and the kind of map, for the header. */ title: string; kind: string;
	modalClass?: readonly string[]; footerClass?: string;
	sections(): ConfigurationSection[];
	/** The section shown first, such as Statistics from a details shortcut. */ initial?: string;
	/** Status lines above the categories: whether a profile is accepted, why a value is unavailable. */ status?(): readonly { text: string; review?: boolean }[];
	/** With a review, the footer offers Review and the actions follow it; without one the actions are offered directly. */ review?(): ConfigurationReview;
	actions(): ConfigurationAction[];
	/** Buttons before Cancel, such as Import image during creation. */ leading?(footer: Setting, dialog: ConfigurationDialog): void;
	/** Randomize every applicable section at once. Absent: each section's own randomization in turn. */ randomizeAll?(): void;
	onClose?(): void;
}
export interface ConfigurationDialog { refresh(focus?: string): void; close(): void; readonly closed: boolean; /** A value is being entered, which a redraw would lose. */ readonly typing: boolean; section: string; page: 'configure' | 'review'; randomize(scope: 'section' | 'all'): void; }

let opened = 0;
/** Every control the dialog may need to focus again after a redraw carries one of these attributes. */
const FOCUS = ['data-config-focus', 'data-maps-focus', 'data-city-focus', 'data-village-focus', 'data-terrain-focus'] as const;
function focusKey(el: Element | null | undefined): string | undefined { if (!el) return undefined; for (const name of FOCUS) { const value = el.getAttribute?.(name); if (value) return `${name}=${value}`; } return undefined; }

export function openConfiguration(app: App, spec: ConfigurationSpec): ConfigurationDialog {
	// Defined here, not at module level, so the Modal is the one Obsidian (or a test) provides when the dialog opens.
	class Configuration extends Modal implements ConfigurationDialog {
		section = spec.initial ?? ''; page: 'configure' | 'review' = 'configure'; closed = false;
		private controller = new AbortController(); private scroll = 0; private readonly ids = `saga-maps-config-${++opened}`;
		get typing(): boolean { return this.contentEl.ownerDocument?.activeElement?.tagName === 'INPUT'; }
		onOpen(): void { this.modalEl.addClass('saga-maps-config-modal', ...(spec.modalClass ?? [])); this.titleEl.setText('Map configuration'); this.refresh(); }
		onClose(): void { this.closed = true; this.controller.abort(); this.contentEl.empty(); spec.onClose?.(); }
		refresh(focus?: string): void {
			if (this.closed) return;
			const doc = this.contentEl.ownerDocument, held = focus ?? focusKey(doc?.activeElement), body = this.contentEl.querySelector?.('.saga-maps-config-body');
			if (body) this.scroll = body.scrollTop;
			this.controller.abort(); this.controller = new AbortController();
			this.draw();
			const restored = this.contentEl.querySelector?.('.saga-maps-config-body'); if (restored) restored.scrollTop = this.scroll;
			if (held) { const [name, value] = held.includes('=') ? held.split(/=(.*)/u) as [string, string] : ['data-config-focus', held];
				this.contentEl.querySelector<HTMLElement>(`[${name}="${value}"]`)?.focus({ preventScroll: true }); }
		}
		randomize(scope: 'section' | 'all'): void {
			try {
				if (scope === 'all') { if (spec.randomizeAll) spec.randomizeAll(); else for (const section of spec.sections()) section.randomize?.(); }
				else spec.sections().find(section => section.id === this.section)?.randomize?.();
			} catch (error) { new Notice(error instanceof Error ? error.message : 'Those settings could not be randomized.'); }
			this.refresh(`data-config-focus=randomize-${scope}`);
		}
		private draw(): void {
			const el = this.contentEl, sections = spec.sections(), signal = this.controller.signal; el.empty(); el.addClass('saga-maps-config');
			if (!sections.some(section => section.id === this.section)) this.section = sections[0]?.id ?? '';
			const header = el.createDiv('saga-maps-config-header'); header.createSpan({ cls: 'saga-maps-config-subject', text: spec.title }); header.createSpan({ cls: 'saga-maps-config-kind', text: spec.kind });
			for (const line of spec.status?.() ?? []) el.createEl('p', { cls: line.review ? 'saga-maps-city-profile-status is-review saga-maps-config-status' : 'saga-maps-city-profile-status saga-maps-config-status', attr: { role: 'status' }, text: line.text });
			const layout = el.createDiv('saga-maps-config-layout'), nav = layout.createDiv({ cls: 'saga-maps-config-nav', attr: { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Configuration categories' } });
			const body = layout.createDiv({ cls: 'saga-maps-config-body', attr: { role: 'tabpanel' } });
			const tabs: HTMLElement[] = [];
			for (const section of sections) {
				const active = this.page === 'configure' && section.id === this.section;
				const tab = nav.createEl('button', { cls: active ? 'saga-maps-config-tab is-active' : 'saga-maps-config-tab', attr: { type: 'button', role: 'tab', 'aria-selected': String(active), tabindex: active || this.page === 'review' && section === sections[0] ? '0' : '-1', id: `${this.ids}-${section.id}`, 'data-config-focus': `tab:${section.id}` } });
				setIcon(tab.createSpan('saga-maps-config-tab-icon'), section.icon); tab.createSpan({ text: section.label }); tabs.push(tab);
				tab.addEventListener('click', () => { this.page = 'configure'; this.section = section.id; this.refresh(`data-config-focus=tab:${section.id}`); });
				tab.addEventListener('keydown', (event: KeyboardEvent) => {
					const index = tabs.indexOf(tab), to = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? index - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
					if (to === null) return; event.preventDefault(); const next = sections[(to + sections.length) % sections.length]!;
					this.page = 'configure'; this.section = next.id; this.refresh(`data-config-focus=tab:${next.id}`);
				});
			}
			if (this.page === 'review') body.setAttribute('aria-label', 'Review'); else body.setAttribute('aria-labelledby', `${this.ids}-${this.section}`);
			if (this.page === 'review' && spec.review) this.drawReview(body, spec.review());
			else for (const section of sections) {
				const shown = section.id === this.section; if (section.lazy && !shown) continue;
				const host = body.createDiv({ cls: 'saga-maps-config-section', attr: { 'data-config-section': section.id } });
				if (!shown) host.setAttribute('hidden', '');
				section.render(host, signal);
			}
			const footer = el.createDiv(`saga-maps-config-footer${spec.footerClass ? ` ${spec.footerClass}` : ''}`);
			// Two direct actions: the shown section, or every applicable setting.
			if (this.page === 'configure' && sections.some(section => section.randomize !== undefined)) {
				const shown = sections.find(section => section.id === this.section), group = footer.createDiv({ cls: 'saga-maps-config-randomize-group', attr: { role: 'group', 'aria-label': 'Randomize' } });
				const button = (scope: 'section' | 'all', icon: string, text: string, label: string, disabled = false) => {
					const el = group.createEl('button', { cls: 'saga-maps-config-randomize', attr: { type: 'button', 'aria-label': label, title: label, 'data-config-focus': `randomize-${scope}` } });
					setIcon(el.createSpan(), icon); el.createSpan({ text }); el.disabled = disabled; el.addEventListener('click', () => this.randomize(scope));
				};
				button('section', 'dices', 'Randomize section', shown?.randomize ? `Randomize ${shown.label.toLowerCase()}` : `Nothing to randomize in ${shown?.label.toLowerCase() ?? 'this section'}`, !shown?.randomize);
				button('all', 'shuffle', 'Randomize all', 'Randomize all settings');
			}
			const actions = new Setting(footer);
			if (this.page === 'configure') spec.leading?.(actions, this);
			if (this.page === 'review') actions.addButton(button => { button.setButtonText('Back').onClick(() => { this.page = 'configure'; this.refresh(`data-config-focus=tab:${this.section}`); }); button.buttonEl.setAttribute('data-config-focus', 'back'); });
			else actions.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
			if (this.page === 'configure' && spec.review) actions.addButton(button => { button.setButtonText('Review').setCta().onClick(() => { this.page = 'review'; this.refresh('data-config-focus=review'); }); button.buttonEl.setAttribute('data-config-focus', 'review'); });
			else for (const action of spec.actions()) actions.addButton(button => {
				button.setButtonText(action.label).setDisabled(!!action.disabled).onClick(() => { if (!this.closed && !action.disabled) action.run(); });
				if (action.cta) button.setCta(); if (action.disabled) button.buttonEl.setAttribute('title', action.disabled);
			});
		}
		private drawReview(body: HTMLElement, review: ConfigurationReview): void {
			const page = body.createDiv({ cls: 'saga-maps-config-section saga-maps-config-review', attr: { 'data-config-section': 'review', 'data-config-focus': 'review', tabindex: '-1' } });
			const list = (title: string, icon: string, lines: readonly string[], empty: string, cls = '') => {
				const box = card(page, { title, icon }); if (cls) box.parentElement?.addClass(cls);
				if (!lines.length) { box.createEl('p', { cls: 'saga-maps-muted', text: empty }); return; }
				const ul = box.createEl('ul'); for (const line of lines) ul.createEl('li', { text: line });
			};
			if (review.issues.length) list('Needs attention', 'triangle-alert', review.issues, '', 'is-review');
			list('Changes', 'list-checks', review.changes, 'No settings changed.');
			list('What applying does', 'git-branch', review.effects, 'Nothing changes on the map.');
		}
	}
	const dialog = new Configuration(app); dialog.open(); return dialog;
}

/** A titled group of settings with an icon, an optional one-line description and help behind an information button. Returns its body. */
export function card(parent: HTMLElement, options: { title: string; icon?: string; description?: string; help?: string }): HTMLElement {
	const box = parent.createDiv('saga-maps-config-card'), head = box.createDiv('saga-maps-config-card-head');
	if (options.icon) setIcon(head.createSpan('saga-maps-config-card-icon'), options.icon);
	const text = head.createDiv('saga-maps-config-card-text'), title = text.createDiv('saga-maps-config-card-title'); title.createSpan({ text: options.title });
	if (options.description) text.createDiv({ cls: 'saga-maps-config-card-description', text: options.description });
	if (options.help) informationIcon(title, options.title, options.help, text);
	return box.createDiv('saga-maps-config-card-body');
}
/** An information button: its text on hover, and on click as a tooltip (Obsidian 1.8.7 and later) or else shown in `below` until
 * clicked again. Help is never lost to a narrow layout and never takes room until asked for. */
export function informationIcon(host: HTMLElement, label: string, text: string, below: HTMLElement): HTMLElement {
	const button = host.createEl('button', { cls: 'clickable-icon saga-maps-city-profile-info', attr: { type: 'button', 'aria-label': `About ${label.toLowerCase()}` } });
	setIcon(button, 'info'); setTooltip(button, text, { placement: 'top' });
	let shown: HTMLElement | null = null;
	button.addEventListener('click', (event: MouseEvent) => {
		event.preventDefault(); event.stopPropagation();
		if (typeof displayTooltip === 'function') { displayTooltip(button, text, { placement: 'top' }); return; }
		if (shown) { shown.remove(); shown = null; } else shown = below.createDiv({ cls: 'saga-maps-config-help', text });
		button.setAttribute('aria-expanded', String(!!shown));
	});
	return button;
}
/** The same button beside a Setting row's name, showing its description under the row on older Obsidian versions. */
export function information(row: Setting, label: string, text: string): void {
	const button = row.nameEl.createEl('button', { cls: 'clickable-icon saga-maps-city-profile-info', attr: { type: 'button', 'aria-label': `About ${label.toLowerCase()}` } });
	setIcon(button, 'info'); setTooltip(button, text, { placement: 'top' });
	let open = false;
	button.addEventListener('click', event => {
		event.preventDefault(); event.stopPropagation();
		if (typeof displayTooltip === 'function') { displayTooltip(button, text, { placement: 'top' }); return; }
		open = !open; row.setDesc(open ? text : ''); button.setAttribute('aria-expanded', String(open));
	});
}
