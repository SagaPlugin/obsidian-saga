import { Modal, Notice, type App } from 'obsidian';
import type { PayoffCard, PayoffChoice, PayoffSelection } from './planning-payoff';

type CardInput = { text: string; title: string };
type SubmitCard = (input: CardInput) => Promise<unknown>;
type Field = (label: string) => HTMLElement;

/**
 * Add promise: collects the card text and optional Title only; PlanningService validates and writes. A refused
 * write keeps the dialog and its draft open. `restoreFocus` returns to the invoking editor however the dialog closes.
 */
export function openAddPromiseModal(app: App, sceneName: string, add: SubmitCard,
	restoreFocus: () => void): void {
	openCardModal(app, sceneName, 'Promise', () => add, restoreFocus);
}

function duplicateLabels(labels: readonly string[]): Set<string> {
	const names = new Set<string>(), repeated = new Set<string>();
	for (const label of labels) {
		if (names.has(label)) repeated.add(label);
		names.add(label);
	}
	return repeated;
}

function cardOptions(select: HTMLSelectElement, cards: readonly PayoffCard[], prompt: string): void {
	select.empty();
	if (cards.length !== 1) select.createEl('option', { text: prompt, value: '' });
	const repeated = duplicateLabels(cards.map(card => card.label));
	const labels = cards.map(card => {
		if (!repeated.has(card.label)) return card.label;
		const body = card.tooltip.trim().replace(/\s+/gu, ' ');
		return body && body !== card.label ? `${card.label} — ${body}` : card.label;
	});
	const identical = duplicateLabels(labels);
	cards.forEach((card, index) => {
		const label = labels[index]!;
		select.createEl('option', { value: card.nodeId, text: identical.has(label) ? `${label} (${card.nodeId})` : label,
			attr: { title: card.tooltip } });
	});
	select.value = cards.length === 1 ? cards[0]!.nodeId : '';
}

export function openAddPayoffModal(app: App, sceneName: string, choices: PayoffChoice[],
	add: (input: CardInput, selection: PayoffSelection) => Promise<unknown>, restoreFocus: () => void): void {
	openCardModal(app, sceneName, 'Payoff', field => {
		const promise = field('Promise').createEl('select', { attr: { 'aria-label': 'Promise' } });
		const continuation = field('Continue from');
		const endpoint = continuation.createEl('select', { attr: { 'aria-label': 'Continue from' } });
		cardOptions(promise, choices, 'Choose a Promise');
		const chosen = () => choices.find(choice => choice.nodeId === promise.value);
		const update = () => {
			const ends = chosen()?.endpoints ?? [];
			cardOptions(endpoint, ends, 'Choose a continuation');
			continuation.hidden = ends.length < 2;
		};
		promise.addEventListener('change', update);
		update();
		return async input => {
			const choice = chosen(), end = choice?.endpoints.find(card => card.nodeId === endpoint.value);
			if (!choice) { promise.focus(); throw new Error('Choose a Promise.'); }
			if (!end) { endpoint.focus(); throw new Error('Choose a continuation.'); }
			await add(input, { promise: choice, endpoint: end });
		};
	}, restoreFocus);
}

function openCardModal(app: App, sceneName: string, type: 'Promise' | 'Payoff', prepare: (field: Field) => SubmitCard,
	restoreFocus: () => void): void {
	const modal = new Modal(app);
	const content = modal.contentEl;
	let busy = false;
	const action = `Add ${type.toLowerCase()}`;
	modal.titleEl.setText(action);
	modal.modalEl.addClass('saga-add-promise');
	content.createEl('p', { cls: 'setting-item-description', text: `Adds a ${type} card connected to ${sceneName} on the Planning Canvas.` });
	const field = (label: string) => { const wrapper = content.createDiv({ cls: 'saga-add-promise-field' }); wrapper.createEl('label', { text: label }); return wrapper; };
	const add = prepare(field);
	const text = field(type).createEl('textarea', { attr: { rows: '4', 'aria-label': type } });
	const title = field('Title (optional)').createEl('input', { type: 'text', attr: { 'aria-label': 'Title' } });
	const buttons = content.createDiv({ cls: 'modal-button-container' });
	const submit = buttons.createEl('button', { cls: 'mod-cta', text: action, attr: { type: 'button' } });
	buttons.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).addEventListener('click', () => modal.close());
	const send = async (): Promise<void> => {
		if (busy) return;
		if (!text.value.trim()) { new Notice(`Enter the ${type.toLowerCase()}.`); text.focus(); return; }
		busy = true; submit.disabled = true;
		try { await add({ text: text.value, title: title.value }); modal.close(); new Notice(`${type} added to planning.`); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { busy = false; submit.disabled = false; }
	};
	submit.addEventListener('click', () => { void send(); });
	text.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } });
	title.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void send(); } });
	// After Obsidian's own close steps, which restore their own earlier selection.
	modal.onClose = () => { content.empty(); window.setTimeout(restoreFocus, 0); };
	modal.open();
	text.focus();
}
