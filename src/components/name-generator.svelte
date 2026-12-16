<script lang="ts">
    import { untrack } from 'svelte';
    import { setIcon } from 'obsidian';
    import type { NameGeneratorForm } from '../name-generator/name-generator-controller';
    import type { NameGeneratorOptions } from '../name-generator/name-generator';
    import { canGenerateWithoutLists } from '../name-generator/name-generator';

    // Each mount owns one fixed form; session changes seed only subsequent mounts.
    const { form: suppliedForm, insert, copy }: { form: NameGeneratorForm; insert: (name: string) => void; copy?: (text: string) => void } = $props();
    const form = untrack(() => suppliedForm);
    const source = form.source;
    let options = $state({ ...form.options });
    let batch = $state(form.batch);
    const results = $derived(batch?.names ?? []);
    let search = $state('');
    const visibleLists = $derived($source.dataset.lists.filter(list => list.fileName.toLowerCase().includes(search.toLowerCase().trim())));
    const sourceFree = $derived(canGenerateWithoutLists(options));
    const entryCount = $derived($source.dataset.lists.reduce((count, list) => count + list.names.length, 0));

    function icon(node: HTMLElement, name: string) { setIcon(node, name); }

    function edit<K extends keyof NameGeneratorOptions>(key: K, value: NameGeneratorOptions[K]) {
        options[key] = value;
        form.edit(key, value);
    }
    function generate() {
        const names = form.generate();
        if (names === null) return;
        batch = form.batch;
    }
</script>

<div class="saga-name-generator">
    <div class="saga-name-results-column">
        <div class="saga-name-results" role="region" aria-label="Generated names">
            <p class="saga-name-result-summary" role="status">{batch && results.length < batch.requestedCount ? `Generated ${results.length} of ${batch.requestedCount} requested names. ${batch.message}` : ''}</p>
            {#each results as name (name)}
                <div class="saga-name-result"><span class="saga-name-result-text">{name}</span><span class="saga-name-result-actions">
                    {#if copy}<button type="button" class="clickable-icon saga-name-result-action" aria-label={`Copy ${name}`} title="Copy name" use:icon={'copy'} onclick={() => copy(name)}></button>{/if}
                    <button type="button" class="clickable-icon saga-name-result-action" aria-label={`Insert ${name}`} title="Insert name" use:icon={'text-cursor-input'} onclick={() => insert(name)}></button>
                </span></div>
            {/each}
        </div>
        <label class="saga-name-row">
            <span class="saga-name-info">Names to generate</span>
            <span class="saga-name-control"><span class="saga-name-value" aria-hidden="true">{options.count}</span>
                <input aria-label="Names to generate" title={String(options.count)} type="range" min="5" max="100" step="5" value={options.count}
                    oninput={event => edit('count', Number(event.currentTarget.value))} />
            </span>
        </label>
        <button class="saga-name-generate" disabled={$source.dataset.status === 'disposed' || $source.dataset.status !== 'ready' && !sourceFree} onclick={generate}>Generate names</button>
    </div>
    <div class="saga-name-controls">
        <div class="saga-name-options">
        <label class="saga-name-row">
            <span class="saga-name-info"><span>Gender</span><span class="saga-name-hint">Select the first name pool</span></span>
            <select class="dropdown" aria-label="Gender" value={options.gender} onchange={event => {
                const value = event.currentTarget.value;
                if (value === 'either' || value === 'male' || value === 'female') edit('gender', value);
            }}><option value="either">Either</option><option value="male">Male</option><option value="female">Female</option></select>
        </label>
        <div class="saga-name-toggles">
            <label><input type="checkbox" checked={options.attemptAlliteration} onchange={event => edit('attemptAlliteration', event.currentTarget.checked)} />Attempt alliteration</label>
            <label><input type="checkbox" checked={options.doubleBarreledSurnames} onchange={event => edit('doubleBarreledSurnames', event.currentTarget.checked)} />Double-barreled surnames</label>
            <label><input type="checkbox" checked={options.forenameInitialsOnly} onchange={event => edit('forenameInitialsOnly', event.currentTarget.checked)} />Forenames use initials only</label>
        </div>
        <label class="saga-name-row">
            <span class="saga-name-info"><span>Forenames per item</span><span class="saga-name-hint">Number of forenames to generate (1–3)</span></span>
            <select class="dropdown saga-name-forename-count" aria-label="Forenames per item" value={options.forenameCount}
                onchange={event => edit('forenameCount', Number(event.currentTarget.value))}>
                <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
            </select>
        </label>
        <hr />
        {#each ['forename', 'surname'] as side}
            {@const typeKey = side === 'forename' ? 'forenameConstraintType' : 'surnameConstraintType'}
            {@const valueKey = side === 'forename' ? 'forenameConstraintValue' : 'surnameConstraintValue'}
            {@const label = side === 'forename' ? 'Forename' : 'Surname'}
            <div class="saga-name-constraint">
                <select class="dropdown" aria-label={`${label} constraint`} value={options[typeKey]} onchange={event => {
                    const value = event.currentTarget.value;
                    if (value === 'exact' || value === 'starts' || value === 'ends' || value === 'contains') edit(typeKey, value);
                }}>
                    <option value="exact">Set {label.toLowerCase()} (default)</option><option value="starts">{label} starts with:</option>
                    <option value="ends">{label} ends with:</option><option value="contains">{label} contains:</option>
                </select>
                <input type="text" aria-label={`${label} constraint text`} placeholder="Text…" value={options[valueKey]} oninput={event => edit(valueKey, event.currentTarget.value)} />
            </div>
        {/each}
        </div>
        <input class="saga-name-search" aria-label="Search name lists" type="search" placeholder="Search name lists…" bind:value={search} />
        <p class="saga-name-status" role="status">{sourceFree ? '' : $source.dataset.message || ($source.dataset.status === 'idle' ? 'Waiting for folder changes…' : '')}</p>
        {#if $source.dataset.status === 'ready'}
            <p class="saga-name-source-summary">{$source.dataset.lists.length} lists · {entryCount} entries · {$source.selected.size} selected</p>
        {/if}
        <div class="saga-name-lists">
            <table class="saga-name-list-table" aria-label="Name lists">
                <colgroup><col /><col class="saga-name-list-type" /><col class="saga-name-list-gender" /><col class="saga-name-list-count" /></colgroup>
                <thead><tr><th scope="col">File</th><th scope="col">Type</th><th scope="col">Gender</th><th scope="col" class="saga-name-list-count">Entries</th></tr></thead>
                <tbody>
                    {#each visibleLists as list (list.id)}
                        <tr>
                            <td><label class="saga-name-list-label"><input type="checkbox" checked={$source.selected.has(list.id)} onchange={event => form.select(list.id, event.currentTarget.checked)} /><span class="saga-name-list-filename" title={list.fileName}>{list.fileName}</span></label></td>
                            <td>{list.type === 'first' ? 'Forename' : 'Surname'}</td>
                            <td>{list.type === 'first' ? list.gender ?? 'unlabelled' : '—'}</td>
                            <td class="saga-name-list-count">{list.names.length}</td>
                        </tr>
                        {#if list.warning}<tr><td colspan="4" class="saga-name-list-warning">{list.warning}</td></tr>{/if}
                    {/each}
                </tbody>
            </table>
            {#if !visibleLists.length && $source.dataset.lists.length}<p class="saga-name-list-empty">No lists match this search.</p>{/if}
        </div>
        <div class="saga-name-actions"><button onclick={() => form.selectAll(true)}>Select all</button><button onclick={() => form.selectAll(false)}>Clear all</button>
            <button disabled={$source.dataset.status === 'loading'} onclick={() => form.reload()}>{$source.dataset.status === 'error' ? 'Retry loading' : 'Reload lists'}</button>
        </div>
    </div>
</div>
