<script lang="ts">
    import { onMount, tick, untrack } from 'svelte';
    import { Notice, setIcon } from 'obsidian';
    import { bindSearchDropdown } from '../shared/search-dropdown';
    import { isDomInstance } from '../shared/dom-instance';
    import { renderCalendarRange } from '../timeline/calendar/calendar-range-picker';
    import type { NarrativeLensController, NarrativeLensChoice, NarrativeLensPlanning, NarrativeLensTarget } from '../binder/narrative-lens-controller';
    import type { NarrativeLensPreset, NarrativeLensPresetChange } from '../binder/narrative-lens-presets';
    import {
        NARRATIVE_LENS_KINDS, NARRATIVE_LENS_LORE_MATCHES, NARRATIVE_LENS_TENSION_MAX, NARRATIVE_LENS_TENSION_MIN,
        emptyNarrativeLensCondition, narrativeLensApplicable, narrativeLensConditionComplete, narrativeLensKind, narrativeLensNeedsPlanning, narrativeLensReferenceName,
        type NarrativeLensCondition, type NarrativeLensConditionKind, type NarrativeLensMatch, type NarrativeLensQuery,
    } from '../binder/narrative-lens';

    const { controller, anchor, onclose, target = null }: {
        controller: NarrativeLensController;
        anchor: HTMLElement;
        /** `focus` returns focus to the Binder's lens button (Escape, close button). */
        onclose: (focus: boolean) => void;
        /**
         * Another consumer of the same conditions (the Scene overview's filter): its query, wording and apply/clear.
         * Without it the dialog applies the Binder's narrative lens through the controller.
         */
        target?: NarrativeLensTarget | null;
    } = $props();

    // Markup reads these through script constants: TypeScript preprocessing (no verbatimModuleSyntax) drops imports used only in markup.
    // What is filtered: scenes, or the target's own subject (Chapters, Timeline events) with its conditions and count.
    const subject = untrack(() => target?.subject ?? null);
    const kinds = subject?.kinds ?? NARRATIVE_LENS_KINDS;
    const noun = subject ?? { one: 'scene', many: 'scenes' };
    const plural = noun.many.charAt(0).toUpperCase() + noun.many.slice(1);
    const loreMatches = NARRATIVE_LENS_LORE_MATCHES;
    const kindOf = narrativeLensKind;
    const tensionValues = Array.from({ length: NARRATIVE_LENS_TENSION_MAX - NARRATIVE_LENS_TENSION_MIN + 1 }, (_, index) => index + NARRATIVE_LENS_TENSION_MIN);

    interface Row { key: number; condition: NarrativeLensCondition }
    let nextKey = 0;
    const applied = untrack(() => target ? target.query : controller.appliedQuery);
    const wording = untrack(() => ({
        title: target?.title ?? 'Narrative lens',
        description: target?.description ?? 'Show only matching scenes in the Binder and manuscript.',
        apply: target?.applyLabel ?? 'Apply lens',
    }));
    let match = $state<NarrativeLensMatch>(applied?.match ?? 'all');
    let rows = $state<Row[]>((applied?.conditions ?? []).map(condition => ({ key: nextKey++, condition: { ...condition } })));
    let choosingKind = $state(false);
    let busy = $state(false);
    let panel: HTMLDivElement;
    let mounted = false;

    const presetScope = untrack(() => target?.presetScope === undefined ? controller.presetScope : target.presetScope);
    let presets = $state.raw<readonly NarrativeLensPreset[]>([]);
    let managingPresets = $state(false);
    let presetForm = $state.raw<{ previous: NarrativeLensPreset | null; restore: NarrativeLensQuery | null } | null>(null);
    let presetName = $state('');
    const newPresetOwner: NarrativeLensPreset['owner']['kind'] = presetScope?.projectId === null ? 'series' : 'project';
    let presetOwner = $state<NarrativeLensPreset['owner']['kind']>(newPresetOwner);

    // Choices are read once per opening; the dialog is short-lived.
    const session = untrack(() => controller.session());
    const offered = (kind: NarrativeLensConditionKind, read: () => readonly NarrativeLensChoice[] | undefined) =>
        kinds.some(entry => entry.kind === kind) ? read() ?? [] : [];
    const choices = untrack(() => ({
        pov: offered('pov', () => controller.characterChoices()),
        lore: offered('lore', () => controller.loreNoteChoices()),
        plotline: offered('plotline', () => controller.plotlineChoices()),
        thread: offered('thread', () => controller.threadChoices()),
        status: offered('status', () => controller.statusChoices()),
        endingType: offered('endingType', () => subject?.choices('endingType')),
        tone: offered('tone', () => subject?.choices('tone')),
        plotPoint: offered('plotPoint', () => subject?.choices('plotPoint')),
        character: offered('character', () => subject?.choices('character')),
        location: offered('location', () => subject?.choices('location')),
        eventPlotline: offered('eventPlotline', () => subject?.choices('eventPlotline')),
        eventThread: offered('eventThread', () => subject?.choices('eventThread')),
        seriesPlotline: offered('seriesPlotline', () => subject?.choices('seriesPlotline')),
        seriesThread: offered('seriesThread', () => subject?.choices('seriesThread')),
    }));
    const total = subject?.total ?? session.sceneCount;
    let planning = $state<NarrativeLensPlanning | null>(null);
    let planningState = $state<'idle' | 'loading' | 'ready'>('idle');

    const query = $derived<NarrativeLensQuery>({ match, conditions: rows.map(row => row.condition) });
    const needsPlanning = $derived(narrativeLensNeedsPlanning(query));
    type DateCondition = Extract<NarrativeLensCondition, { kind: 'worldDate' }>;
    /** What stops a date range from reading: its ends in the wrong order (blocked), or no way onto this calendar. */
    const dateCheck = (condition: NarrativeLensCondition) => condition.kind === 'worldDate' ? subject?.dates?.check(condition) ?? null : null;
    const complete = (condition: NarrativeLensCondition) => narrativeLensConditionComplete(condition) && !dateCheck(condition)?.blocked;
    const completeCount = $derived(rows.filter(row => complete(row.condition)).length);
    const matches = $derived(needsPlanning && planningState !== 'ready' ? null : (subject ?? session).count(query, planning?.facts ?? null));
    const completeQuery = $derived(narrativeLensApplicable(query) && rows.every(row => complete(row.condition)));
    const canApply = $derived(!busy && completeQuery && (!needsPlanning || planningState === 'ready'));

    $effect(() => {
        const promiseRows = rows.some(row => row.condition.kind === 'promise' || row.condition.kind === 'thread');
        if (promiseRows && planningState === 'idle') void loadPlanning();
    });

    async function loadPlanning(): Promise<void> {
        planningState = 'loading';
        planning = await controller.loadPlanning();
        planningState = 'ready';
    }

    function icon(node: HTMLElement, name: string) {
        setIcon(node, name);
        return { update(next: string) { node.empty(); setIcon(node, next); } };
    }

    function kindAvailable(kind: NarrativeLensConditionKind): boolean {
        if (kind === 'promise' || kind === 'tension') return true;
        if (kind === 'worldDate') return Boolean(subject?.dates);
        return choices[kind].length > 0;
    }

    function kindUnavailableReason(kind: NarrativeLensConditionKind): string {
        const reason = subject?.unavailable?.(kind);
        if (reason) return reason;
        switch (kind) {
            case 'pov': return 'No character lore in this project';
            case 'lore': return 'No lore notes in this project';
            case 'plotline': return 'No plotlines in this project';
            case 'thread': return 'No threads in this project';
            case 'status': return 'No Binder statuses are defined';
            case 'plotPoint': return 'No plot point cards on the Planning Canvas';
            case 'character': return 'No event in this timeline has a character';
            case 'location': return 'No event in this timeline has a location';
            default: return '';
        }
    }

    function addCondition(kind: NarrativeLensConditionKind): void {
        const condition = emptyNarrativeLensCondition(kind);
        // A new range is written on the calendar the timeline shows; it keeps that calendar afterwards.
        rows = [...rows, { key: nextKey++, condition: condition.kind === 'worldDate' ? { ...condition, calendar: subject?.dates?.current ?? null } : condition }];
        choosingKind = false;
    }

    function removeRow(key: number): void {
        rows = rows.filter(row => row.key !== key);
    }

    function setId(row: Row, value: string): void {
        if (row.condition.kind !== 'pov' && row.condition.kind !== 'lore' && row.condition.kind !== 'tension' && row.condition.kind !== 'worldDate') row.condition = { ...row.condition, id: value };
    }

    function setTension(row: Row, edge: 'min' | 'max', value: number): void {
        if (row.condition.kind !== 'tension') return;
        const next = { ...row.condition, [edge]: value };
        // Keep the range ordered: moving one end past the other moves both.
        if (next.min > next.max) { if (edge === 'min') next.max = value; else next.min = value; }
        row.condition = next;
    }

    function setLoreMatch(row: Row, value: string): void {
        if (row.condition.kind === 'lore' && NARRATIVE_LENS_LORE_MATCHES.some(entry => entry.value === value))
            row.condition = { ...row.condition, match: value as typeof row.condition.match };
    }

    type PickedCondition = Exclude<NarrativeLensCondition, { kind: 'tension' | 'worldDate' }>;

    /** A date range: two fields over one calendar, the range's own. Redrawn only with its row. */
    function dateRange(host: HTMLElement, params: { row: Row }) {
        const { row } = params, condition = row.condition, dates = subject?.dates;
        const scale = condition.kind === 'worldDate' ? dates?.scale(condition.calendar) : null;
        if (condition.kind !== 'worldDate' || !dates || !scale) return {};
        const { calendar } = condition;
        const picker = renderCalendarRange(host, scale, {
            from: [...condition.from], to: [...condition.to], home: dates.home(calendar), marked: (start, end) => dates.marked(calendar, start, end),
            change: (from, to) => { if (row.condition.kind === 'worldDate') row.condition = { ...row.condition, from, to }; },
        });
        return { destroy() { picker.dispose(); } };
    }

    /** Names the range's calendar where more than Standard dates are in play. */
    function dateCalendarName(condition: DateCondition): string {
        const scale = subject?.dates?.scale(condition.calendar);
        return scale && (condition.calendar || subject?.dates?.current) ? scale.name : '';
    }

    /** The condition's value: a lore path for POV/Lore note, otherwise an ID. */
    function pickedValue(condition: PickedCondition): string {
        return condition.kind === 'pov' || condition.kind === 'lore' ? condition.path : condition.id;
    }

    function setPicked(row: Row, value: string): void {
        const condition = row.condition;
        if (condition.kind === 'pov' || condition.kind === 'lore') row.condition = { ...condition, path: value };
        else setId(row, value);
    }

    function pickerOptions(condition: PickedCondition): readonly NarrativeLensChoice[] {
        return condition.kind === 'promise' ? planning?.promises ?? [] : choices[condition.kind];
    }

    /** The chosen option's identity marker (status icon, storyline colour dot), shown at the start of the field. */
    function pickedIcon(condition: PickedCondition): NarrativeLensChoice['icon'] {
        const value = pickedValue(condition);
        return value && condition.kind !== 'pov' && condition.kind !== 'lore'
            ? pickerOptions(condition).find(option => option.value === value)?.icon : undefined;
    }

    function pickedLabel(condition: PickedCondition): string {
        const value = pickedValue(condition);
        if (!value) return '';
        if (condition.kind === 'pov' || condition.kind === 'lore') return controller.loreTitle(value);
        return pickerOptions(condition).find(option => option.value === value)?.label
            ?? (subject?.unavailable ? narrativeLensReferenceName(value, condition.kind) : value);
    }

    /** Placeholder, or why the picker can't be used yet (Promise/Payoff needs the Canvas). */
    function pickerPlaceholder(condition: PickedCondition): { text: string; disabled: boolean } {
        if (condition.kind === 'promise') {
            if (planningState !== 'ready') return { text: 'Reading the Planning Canvas…', disabled: true };
            if (!planning) return { text: 'No Planning Canvas', disabled: true };
            if (!planning.promises.length) return { text: 'No promises', disabled: true };
            return { text: 'Choose a promise', disabled: false };
        }
        const text = { pov: 'Choose a character', lore: 'Choose a lore note', plotline: 'Choose a plotline', thread: 'Choose a thread', status: 'Choose a status',
            endingType: 'Choose an ending type', tone: 'Choose a tone', plotPoint: 'Choose a plot point',
            character: 'Choose a character', location: 'Choose a location',
            eventPlotline: 'Choose a plotline', seriesPlotline: 'Choose a plotline', eventThread: 'Choose a thread', seriesThread: 'Choose a thread' }[condition.kind];
        return { text, disabled: !pickerOptions(condition).length };
    }

    /**
     * Saga's searchable dropdown (the Plot pickers' `bindSearchDropdown`), floating in the top layer so the list is
     * never clipped by this dialog. Candidates are read each time the list opens; the chevron opens every choice.
     */
    function picker(host: HTMLElement, params: { row: Row }) {
        const input = host.querySelector<HTMLInputElement>('input');
        const chevron = host.querySelector<HTMLButtonElement>('.saga-lens-picker-open');
        const control = host.querySelector<HTMLElement>('.saga-plot-pov-control');
        if (!input || !control) return {};
        let current = params;
        const candidates = () => {
            const condition = current.row.condition;
            return condition.kind === 'tension' || condition.kind === 'worldDate' ? [] : pickerOptions(condition)
                .map(option => ({ title: option.label, path: option.path ?? option.value, value: option.value, ...(option.detail ? { detail: option.detail } : {}), ...(option.icon ? { icon: option.icon } : {}) }));
        };
        const binding = bindSearchDropdown(host, input, `lens-${current.row.key}`, candidates, candidate => {
            setPicked(current.row, candidate.value);
            input.value = candidate.title;
        }, undefined, { anchor: control }, false);
        const open = () => { if (!input.disabled) binding(); };
        chevron?.addEventListener('click', open);
        return {
            update(next: typeof params) { current = next; },
            destroy() { chevron?.removeEventListener('click', open); binding.dispose(); },
        };
    }

    function clearPicked(row: Row, host: HTMLElement | null): void {
        setPicked(row, '');
        const input = host?.querySelector('input');
        if (input) { input.value = ''; input.focus(); }
    }

    async function apply(preset?: NarrativeLensPreset): Promise<void> {
        if (busy || presetForm || (!preset && !canApply)) return;
        busy = true;
        try {
            const next = preset?.query ?? $state.snapshot(query);
            if (target) await target.apply(next);
            else await controller.apply(next);
            if (mounted) onclose(false);
        } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
        } finally {
            busy = false;
        }
    }

    function loadDraft(next: NarrativeLensQuery): void {
        match = next.match;
        rows = next.conditions.map(condition => ({ key: nextKey++, condition: { ...condition } }));
        choosingKind = false;
    }

    function presetOwnerLabel(owner: NarrativeLensPreset['owner']['kind']): string {
        return owner === 'project' ? 'This project' : 'This Series';
    }

    function openPresetForm(previous: NarrativeLensPreset | null): void {
        presetForm = { previous, restore: previous ? $state.snapshot(query) : null };
        presetName = previous?.name ?? '';
        presetOwner = previous?.owner.kind ?? newPresetOwner;
        if (previous) loadDraft(previous.query);
        void tick().then(() => {
            if (mounted) panel.querySelector<HTMLInputElement>('.saga-lens-preset-name')?.focus();
        });
    }

    function focusPresetControl(): void {
        void tick().then(() => {
            if (!mounted) return;
            const button = managingPresets ? '.saga-lens-manage-presets' : '.saga-lens-save-criteria';
            (panel.querySelector<HTMLButtonElement>(`${button}:not(:disabled)`) ?? panel).focus();
        });
    }

    function closePresetForm(restore: boolean): void {
        if (restore && presetForm?.restore) loadDraft(presetForm.restore);
        presetForm = null;
        focusPresetControl();
    }

    async function changePreset(change: NarrativeLensPresetChange): Promise<void> {
        if (!presetScope || busy) return;
        busy = true;
        try {
            await controller.changePreset(presetScope, change);
            if (!mounted) return;
            if (change.kind === 'save') closePresetForm(false);
            else focusPresetControl();
        } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
        } finally {
            busy = false;
        }
    }

    function savePreset(event: SubmitEvent): void {
        event.preventDefault();
        if (!presetForm || !presetName.trim() || !completeQuery) return;
        void changePreset({ kind: 'save', previous: presetForm.previous, name: presetName, owner: presetOwner, query: $state.snapshot(query) });
    }

    function clearAll(): void {
        rows = [];
        match = 'all';
        choosingKind = false;
        if (target) target.clear();
        else controller.clear();
        // Clear disables itself; keep focus in the dialog, so Escape still closes it.
        panel.focus({ preventScroll: true });
    }

    function position(): void {
        if (!panel) return;
        const view = anchor.ownerDocument.defaultView ?? window;
        const bounds = anchor.getBoundingClientRect();
        const width = Math.min(440, view.innerWidth - 16);
        const left = Math.max(8, Math.min(bounds.left - 12, view.innerWidth - width - 8));
        const top = Math.min(bounds.bottom + 6, view.innerHeight - 160);
        panel.setCssProps({
            '--saga-lens-left': `${left}px`, '--saga-lens-top': `${top}px`, '--saga-lens-width': `${width}px`,
            '--saga-lens-max-height': `${Math.max(160, view.innerHeight - top - 8)}px`,
            '--saga-lens-arrow': `${Math.max(14, Math.min(width - 24, bounds.left + bounds.width / 2 - left))}px`,
        });
    }

    onMount(() => {
        mounted = true;
        const doc = anchor.ownerDocument;
        const view = doc.defaultView ?? window;
        panel.showPopover?.();
        position();
        // Focus the dialog itself: no field (or its dropdown) opens until the writer acts.
        panel.focus({ preventScroll: true });
        // Outside press closes it in place, like Saga's other anchored dialogs. The search lists live inside it.
        const outside = (event: PointerEvent) => {
            const target = event.target;
            if (!isDomInstance(target, Node) || panel.contains(target) || anchor.contains(target)) return;
            // The Binder's lens toggles (button and pill) open/close it themselves; closing here first would reopen it.
            if (isDomInstance(target, Element) && target.closest('[data-narrative-lens-toggle]')) return;
            onclose(false);
        };
        doc.addEventListener('pointerdown', outside, true);
        view.addEventListener('resize', position);
        const unsubscribePresets = presetScope && controller.subscribePresets(presetScope, list => {
            if (list === null) onclose(false);
            else {
                // A preset with a condition this dialog doesn't offer (a Chapter's, over scenes) is left for the dialog that does.
                presets = list.filter(preset => preset.query.conditions.every(condition => kinds.some(entry => entry.kind === condition.kind)));
                if (!presets.length) managingPresets = false;
            }
        });
        return () => {
            mounted = false;
            unsubscribePresets?.();
            doc.removeEventListener('pointerdown', outside, true);
            view.removeEventListener('resize', position);
            if (panel?.matches(':popover-open')) panel.hidePopover?.();
        };
    });

    function keydown(event: KeyboardEvent): void {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (choosingKind) { choosingKind = false; return; }
        if (presetForm && !busy) { closePresetForm(true); return; }
        if (managingPresets && !busy) { managingPresets = false; focusPresetControl(); return; }
        onclose(true);
    }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
    class="saga-lens-dialog"
    popover="manual"
    role="dialog"
    aria-label={wording.title}
    tabindex="-1"
    bind:this={panel}
    onkeydown={keydown}
>
    <div class="saga-lens-head">
        <span class="saga-lens-head-icon" use:icon={'layers'} aria-hidden="true"></span>
        <div class="saga-lens-head-text">
            <div class="saga-lens-title">{wording.title}</div>
            <div class="saga-lens-description">{wording.description}</div>
        </div>
        <button type="button" class="clickable-icon saga-lens-close" aria-label="Close" title="Close" use:icon={'x'} onclick={() => onclose(true)}></button>
    </div>

    <div class="saga-lens-section">
        <div class="saga-lens-section-head">
            <span class="saga-lens-section-title"><span class="saga-lens-section-icon" use:icon={'filter'} aria-hidden="true"></span>Conditions</span>
            <div class="saga-lens-segmented" role="group" aria-label="Combine conditions">
                <button type="button" class:is-active={match === 'all'} aria-pressed={match === 'all'} title={`${plural} must match every condition`} onclick={() => { match = 'all'; }}>Match all</button>
                <button type="button" class:is-active={match === 'any'} aria-pressed={match === 'any'} title={`${plural} may match any condition`} onclick={() => { match = 'any'; }}>Match any</button>
            </div>
        </div>

        {#each rows as row (row.key)}
            {@const kind = kindOf(row.condition.kind)}
            {@const condition = row.condition}
            <div class="saga-lens-condition" class:is-incomplete={!complete(condition)} class:is-dates={condition.kind === 'worldDate'}>
                <span class="saga-lens-condition-label">
                    <span class="saga-lens-condition-icon" use:icon={kind.icon} aria-hidden="true"></span>
                    <span>{kind.label}</span>
                </span>
                <div class="saga-lens-condition-control">
                    {#if condition.kind === 'tension'}
                        <div class="saga-lens-range">
                            <select class="dropdown saga-lens-select" aria-label="Lowest tension" value={String(condition.min)}
                                onchange={event => setTension(row, 'min', Number(event.currentTarget.value))}>
                                {#each tensionValues as value (value)}
                                    <option value={String(value)}>{value}</option>
                                {/each}
                            </select>
                            <span class="saga-lens-range-to">to</span>
                            <select class="dropdown saga-lens-select" aria-label="Highest tension" value={String(condition.max)}
                                onchange={event => setTension(row, 'max', Number(event.currentTarget.value))}>
                                {#each tensionValues as value (value)}
                                    <option value={String(value)}>{value}</option>
                                {/each}
                            </select>
                        </div>
                    {:else if condition.kind === 'worldDate'}
                        {@const check = dateCheck(condition)}
                        {@const calendarName = dateCalendarName(condition)}
                        <div use:dateRange={{ row }}></div>
                        {#if calendarName}<div class="saga-lens-date-note">{calendarName}</div>{/if}
                        {#if check}<div class="saga-lens-date-note is-warning" role="status">{check.message}</div>{/if}
                    {:else}
                        {@const placeholder = pickerPlaceholder(condition)}
                        {@const chosen = pickedIcon(condition)}
                        {@const reason = placeholder.disabled ? subject?.unavailable?.(condition.kind) : ''}
                        <!-- The Plot picker: field, clear and chevron in one control over Saga's searchable dropdown. -->
                        <div class="saga-plot-pov-values saga-lens-picker" use:picker={{ row }}>
                            <div class="saga-plot-pov-control">
                                {#if chosen && 'dot' in chosen}
                                    <span class="saga-lens-picker-icon is-dot" class:is-uncolored={!chosen.color} class:has-color={Boolean(chosen.color)}
                                        style:--saga-option-icon-color={chosen.color} aria-hidden="true"></span>
                                {:else if chosen}
                                    <span class="saga-lens-picker-icon" class:has-color={Boolean(chosen.color)} style:--saga-option-icon-color={chosen.color}
                                        use:icon={chosen.icon} aria-hidden="true"></span>
                                {/if}
                                <input
                                    type="search"
                                    class="saga-plot-control"
                                    placeholder={placeholder.text}
                                    aria-label={kind.label}
                                    autocomplete="off"
                                    disabled={placeholder.disabled}
                                    value={pickedLabel(condition)}
                                />
                                {#if pickedValue(condition)}
                                    <button type="button" class="saga-plot-icon-button saga-plot-quiet-icon" aria-label={`Clear ${kind.label.toLocaleLowerCase()}`}
                                        title={`Clear ${kind.label.toLocaleLowerCase()}`} use:icon={'x'}
                                        onclick={event => clearPicked(row, event.currentTarget.closest('.saga-lens-picker'))}></button>
                                {/if}
                                <button type="button" class="saga-plot-icon-button saga-plot-quiet-icon saga-lens-picker-open" disabled={placeholder.disabled}
                                    aria-label={`Choose ${kind.label.toLocaleLowerCase()}`} title={`Choose ${kind.label.toLocaleLowerCase()}`} use:icon={'chevron-down'}></button>
                            </div>
                        </div>
                        {#if reason}<div class="saga-lens-date-note is-warning" role="status">{reason}</div>{/if}
                        {#if condition.kind === 'lore'}
                            <select class="dropdown saga-lens-select" aria-label="Lore presence" value={condition.match}
                                onchange={event => setLoreMatch(row, event.currentTarget.value)}>
                                {#each loreMatches as option (option.value)}
                                    <option value={option.value}>{option.label}</option>
                                {/each}
                            </select>
                        {/if}
                    {/if}
                </div>
                <button type="button" class="clickable-icon saga-lens-remove" aria-label={`Remove ${kind.label} condition`} title="Remove condition"
                    use:icon={'x'} onclick={() => removeRow(row.key)}></button>
            </div>
        {/each}

        {#if choosingKind}
            <div class="saga-lens-kinds" role="group" aria-label="Condition type">
                {#each kinds as option (option.kind)}
                    <button type="button" class="saga-lens-kind" disabled={!kindAvailable(option.kind)}
                        title={kindAvailable(option.kind) ? `Add a ${option.label} condition` : kindUnavailableReason(option.kind)}
                        onclick={() => addCondition(option.kind)}>
                        <span class="saga-lens-kind-icon" use:icon={option.icon} aria-hidden="true"></span>{option.label}
                    </button>
                {/each}
            </div>
        {:else}
            <button type="button" class="saga-lens-add" onclick={() => { choosingKind = true; }}>
                <span class="saga-lens-add-icon" use:icon={'plus'} aria-hidden="true"></span>Add condition
            </button>
        {/if}
    </div>

    <div class="saga-lens-footer">
        <span class="saga-lens-count" role="status">
            <span class="saga-lens-count-icon" use:icon={subject?.icon ?? 'file-text'} aria-hidden="true"></span>
            {#if !completeCount}
                {total} {total === 1 ? noun.one : noun.many}
            {:else if matches === null}
                Reading the Planning Canvas…
            {:else}
                {matches} of {total} {total === 1 ? `${noun.one} matches` : `${noun.many} match`}
            {/if}
        </span>
        {#if !presetForm}
            <button type="button" class="saga-lens-clear" disabled={busy || (!rows.length && !(target ? target.query : controller.appliedQuery))} onclick={clearAll}>Clear</button>
            <button type="button" class="mod-cta saga-lens-apply" disabled={!canApply}
                title={canApply ? wording.apply : rows.length ? 'Complete every condition first' : 'Add a condition first'} onclick={() => void apply()}>{wording.apply}</button>
        {/if}
    </div>

    {#if presetScope}
        <div class="saga-lens-section saga-lens-presets">
            {#if presetForm}
                <form class="saga-lens-preset-form" onsubmit={savePreset}>
                    <div class="saga-lens-preset-fields">
                        <label>
                            Name
                            <input type="text" class="saga-lens-preset-name" bind:value={presetName} disabled={busy} />
                        </label>
                        <label>
                            Scope
                            <select class="dropdown saga-lens-select" bind:value={presetOwner} disabled={busy}>
                                {#if presetScope.projectId}<option value="project">This project</option>{/if}
                                {#if presetScope.seriesId}<option value="series">This Series</option>{/if}
                            </select>
                        </label>
                    </div>
                    <div class="saga-lens-preset-actions">
                        <button type="button" disabled={busy} onclick={() => closePresetForm(true)}>Cancel</button>
                        <button type="submit" class="mod-cta" disabled={busy || !completeQuery || !presetName.trim()}>
                            {presetForm.previous ? 'Save changes' : 'Save criteria'}
                        </button>
                    </div>
                </form>
            {:else}
                <div class="saga-lens-preset-actions">
                    <button type="button" class="saga-lens-save-criteria" disabled={busy || !completeQuery} onclick={() => openPresetForm(null)}>Save criteria</button>
                    <button type="button" class="saga-lens-manage-presets" aria-expanded={managingPresets} disabled={busy || !presets.length}
                        onclick={() => { managingPresets = !managingPresets; }}>Manage presets</button>
                </div>
                {#if managingPresets}
                    {#each presets as preset (preset.id)}
                        <div class="saga-lens-preset-row">
                            <div class="saga-lens-preset-label">
                                <div class="saga-lens-preset-text" title={preset.name}>{preset.name}</div>
                                <div class="saga-lens-preset-scope">{presetOwnerLabel(preset.owner.kind)}</div>
                            </div>
                            <button type="button" disabled={busy} aria-label={`Edit ${preset.name} (${presetOwnerLabel(preset.owner.kind)})`}
                                onclick={() => openPresetForm(preset)}>Edit</button>
                            <button type="button" disabled={busy} aria-label={`Remove ${preset.name} (${presetOwnerLabel(preset.owner.kind)})`}
                                onclick={() => void changePreset({ kind: 'remove', previous: preset })}>Remove</button>
                        </div>
                    {/each}
                {/if}
            {/if}
            {#if presets.length}
                <div class="saga-lens-kinds" role="group" aria-label="Saved presets">
                    {#each presets as preset (preset.id)}
                        <button type="button" class="saga-lens-kind saga-lens-preset-pill" disabled={busy || Boolean(presetForm)}
                            aria-label={`Apply ${preset.name} (${presetOwnerLabel(preset.owner.kind)})`} title={`${preset.name} · ${presetOwnerLabel(preset.owner.kind)}`}
                            onclick={() => void apply(preset)}>
                            <span class="saga-lens-kind-icon" use:icon={preset.owner.kind === 'series' ? 'layers' : 'book-open'} aria-hidden="true"></span>
                            <span class="saga-lens-preset-text">{preset.name}</span>
                        </button>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</div>
