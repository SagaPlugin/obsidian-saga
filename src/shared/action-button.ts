import { setIcon } from 'obsidian';

export interface ActionButtonOptions {
	/** The visible label; it stays the button's own text, so its accessible name and existing lookups are unchanged. */
	text: string;
	/** A small Lucide icon before the label. */
	icon?: string;
	title?: string;
	/** Extra classes, such as a panel's own hook. */
	cls?: string;
	/** Restrained accent for the card's main action. */
	accent?: boolean;
}

/**
 * Saga's flat contextual action in a sidebar card or row: hairline border, small icon and label, no raised fill
 * (see docs/ui.md, "Sidebar panel actions"). Panel-level primary actions keep `mod-cta` instead.
 */
export function actionButton(parent: HTMLElement, { text, icon, title, cls, accent }: ActionButtonOptions): HTMLButtonElement {
	const button = parent.createEl('button', { cls: ['saga-action-button', accent ? 'mod-accent' : '', cls ?? ''].filter(Boolean).join(' '), text,
		attr: { type: 'button', ...(title ? { title } : {}) } });
	if (icon) setIcon(button.createSpan({ cls: 'saga-action-button-icon', prepend: true, attr: { 'aria-hidden': 'true' } }), icon);
	return button;
}

/** The icon-only member of the same family, for a utility action beside contextual text actions or at a row's end. */
export function actionIconButton(parent: HTMLElement, icon: string, label: string, options: { cls?: string; accent?: boolean } = {}): HTMLButtonElement {
	const button = parent.createEl('button', { cls: ['saga-action-button', 'mod-icon', options.accent ? 'mod-accent' : '', options.cls ?? ''].filter(Boolean).join(' '),
		attr: { type: 'button', title: label, 'aria-label': label } });
	setIcon(button, icon);
	return button;
}
