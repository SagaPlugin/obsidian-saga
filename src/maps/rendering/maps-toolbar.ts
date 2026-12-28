import { Menu } from 'obsidian';

type ToolbarButton = (parent: HTMLElement, text: string, icon: string, action: () => void, key?: string) => HTMLButtonElement;
/** Space between two controls of one group; the stylesheet's `--size-4-1`. */
const CONTROL_GAP = 4;

/**
 * The one toolbar row of every map type and of the Atlas. The groups and their order are fixed here, so a control has one place
 * whichever map shows it, and a group without controls takes no room (styles.css). What the map is and what is done to it stands
 * at the left, measuring and the camera at the right.
 *
 * The row stays within reach at any width without a second row: the name shortens (styles.css), the zoom percentage goes, and then
 * the least used controls move into a menu at the far right. That is measured rather than set at fixed widths, because each map
 * offers other controls. The control itself stays in the row, hidden, and the menu presses it.
 */
export class MapsToolbar {
	readonly el: HTMLElement;
	/** The way back: the parent map or the Atlas. */ readonly place: HTMLElement;
	readonly identity: HTMLElement;
	/** What the map is made from, its configuration and its messages. */ readonly make: HTMLElement;
	/** What the map shows and how. */ readonly view: HTMLElement;
	readonly edit: HTMLElement;
	readonly links: HTMLElement;
	/** The Atlas's search field. */ readonly search: HTMLElement;
	readonly navigation: HTMLElement;
	readonly measure: HTMLElement;
	readonly reload: HTMLElement;
	readonly zoom: HTMLElement;
	/** Removal, apart from Fit. */ readonly end: HTMLElement;
	private readonly more: HTMLButtonElement;
	private folded: HTMLElement[] = [];
	private width = 0;
	private observer?: ResizeObserver;

	constructor(root: HTMLElement, label: string, button: ToolbarButton) {
		this.el = root.createDiv({ cls: 'saga-maps-toolbar', attr: { role: 'group', 'aria-label': label } });
		const group = (parent: HTMLElement, name: string, cls = '') => parent.createDiv({ cls: `saga-maps-control-group${cls ? ` ${cls}` : ''}`, attr: { role: 'group', 'aria-label': name } });
		this.place = group(this.el, 'Containing map'); this.identity = this.el.createDiv('saga-maps-map-identity');
		this.make = group(this.el, 'Generation'); this.view = group(this.el, 'Map view'); this.edit = group(this.el, 'Map editing', 'saga-maps-edit-tools');
		this.links = group(this.el, 'Linked maps'); this.search = group(this.el, 'Find'); this.navigation = group(this.el, 'Map navigation', 'saga-maps-navigation');
		this.measure = group(this.navigation, 'Measuring'); this.reload = group(this.navigation, 'Reload'); this.zoom = this.navigation.createDiv('saga-maps-zoom');
		this.end = group(this.navigation, 'Removal', 'saga-maps-toolbar-end');
		this.more = button(this.navigation, 'More map controls', 'ellipsis', () => this.openMore(), 'more'); this.more.addClass('saga-maps-toolbar-more', 'is-folded'); this.more.setAttribute('aria-haspopup', 'menu');
		// The observer reports a new row before it is first painted, and after layout, so nothing flickers and reading sizes is cheap.
		const Observer = this.el.ownerDocument.defaultView?.ResizeObserver;
		if (Observer) { this.observer = new Observer(() => { if (this.el.clientWidth !== this.width) this.fit(); }); this.observer.observe(this.el); }
	}
	dispose(): void { this.observer?.disconnect(); this.observer = undefined; }
	/** Least used first: what goes into the menu as the row narrows. */
	private foldable(): HTMLElement[] { return [this.reload, this.end, this.links, this.edit, this.measure].flatMap(group => (Array.from(group.children) as HTMLElement[]).reverse()); }
	/** Fits the row to its width. Called again where a control appears without a new row. */
	fit(): void {
		const { el } = this; this.width = el.clientWidth; if (!this.width) return;
		el.removeClass('is-compact'); for (const item of this.folded) item.removeClass('is-folded'); this.folded = []; this.more.addClass('is-folded');
		let over = el.scrollWidth - this.width; if (over <= 0) return;
		const items = this.foldable(), sizes = items.map(item => item.offsetWidth), label = el.querySelector<HTMLElement>('.saga-maps-zoom-label')?.offsetWidth ?? 0;
		el.addClass('is-compact'); over -= label; if (over <= 0 || !items.length) return;
		over += (sizes[0] ?? 0) + CONTROL_GAP; this.more.removeClass('is-folded');
		for (let index = 0; index < items.length && over > 0; index++) { items[index]!.addClass('is-folded'); this.folded.push(items[index]!); over -= sizes[index]! + CONTROL_GAP; }
	}
	private openMore(): void {
		const menu = new Menu(), box = this.more.getBoundingClientRect(), folded = new Set(this.folded), end = new Set(Array.from(this.end.children));
		// In the order of the row, with removal apart as it is there.
		for (const item of [this.edit, this.links, this.measure, this.reload, this.end].flatMap(group => Array.from(group.children) as HTMLButtonElement[]).filter(item => folded.has(item))) {
			if (end.has(item)) menu.addSeparator();
			menu.addItem(entry => { entry.setTitle(item.getAttribute('aria-label') ?? '').setIcon(item.getAttribute('data-maps-icon')).setDisabled(item.disabled);
				if (item.getAttribute('aria-pressed') === 'true') entry.setChecked(true);
				// Pressed once this menu has closed: some controls open a menu of their own.
				entry.onClick(() => { this.el.ownerDocument.defaultView?.setTimeout(() => { if (item.isConnected && !item.disabled) item.click(); }, 0); }); });
		}
		menu.showAtPosition({ x: box.left, y: box.bottom });
	}
}
/** Where a control's own menu opens: at the control, or at the More button while the control is folded into it. */
export function toolbarAnchor(control: HTMLElement): DOMRect {
	return ((control.hasClass('is-folded') ? control.closest('.saga-maps-toolbar')?.querySelector('.saga-maps-toolbar-more') : null) ?? control).getBoundingClientRect();
}
