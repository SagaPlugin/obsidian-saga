/** A transient inline draft. Read/commit callbacks retain the scene or Canvas authority. */
export class InlineSummaryEditor {
	private input: HTMLTextAreaElement | null = null;
	private generation = 0;
	private disposed = false;
	private text = '';
	private begin = (event: MouseEvent): void => {
		event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
		void this.open();
	};
	constructor(private element: HTMLElement, private read: () => Promise<string>,
		private write: (value: string, expected: string) => Promise<void>, private error: (error: unknown) => void) {
		element.addEventListener('dblclick', this.begin);
	}
	setText(text: string): void {
		this.text = text;
		if (!this.input && this.element.textContent !== text) this.element.textContent = text;
	}
	async open(): Promise<void> {
		if (this.disposed || this.input) return;
		const generation = ++this.generation;
		try {
			const expected = await this.read();
			if (this.disposed || generation !== this.generation) return;
			const input = this.element.ownerDocument.createElement('textarea');
			input.className = 'saga-planning-summary-input'; input.value = expected;
			input.setAttribute('aria-label', 'Edit summary');
			this.element.classList?.add?.('is-editing');
			this.element.textContent = ''; this.element.appendChild(input); this.input = input;
			let committing = false;
			const commit = async (): Promise<void> => {
				if (committing || this.disposed || this.input !== input) return;
				committing = true; input.disabled = true;
				try { if (input.value !== expected) await this.write(input.value, expected); }
				catch (error) { this.error(error); }
				finally { if (this.input === input) this.cancel(); }
			};
			input.addEventListener('blur', () => { void commit(); });
			for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu'] as const)
				input.addEventListener(type, event => event.stopPropagation());
			input.addEventListener('keydown', event => {
				event.stopPropagation();
				if (event.isComposing) return;
				if (event.key === 'Escape') { event.preventDefault(); this.cancel(); }
				else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void commit(); }
			});
			input.focus(); input.select();
		} catch (error) { if (!this.disposed && generation === this.generation) this.error(error); }
	}
	cancel(): void {
		this.generation++; const input = this.input; this.input = null;
		input?.remove(); this.element.classList?.remove?.('is-editing'); this.element.textContent = this.text;
	}
	dispose(): void { this.disposed = true; this.cancel(); this.element.removeEventListener('dblclick', this.begin); }
}
