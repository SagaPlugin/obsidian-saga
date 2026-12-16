import { SaxesParser } from 'saxes';

export interface SourceElement {
	name: string;
	attributes: Record<string, string>;
	text: string;
	children: SourceElement[];
}

/** Only local UTF-8 XML with predefined/numeric entities. There is no entity resolver. */
export function readXml(bytes: Uint8Array, expectedRoot: string): SourceElement {
	const parser = new SaxesParser();
	const stack: SourceElement[] = [];
	let root: SourceElement | undefined, elements = 0;
	parser.on('doctype', () => { throw new Error('XML document types are unsupported.'); });
	parser.on('xmldecl', declaration => {
		if (declaration.encoding && !/^utf-8$/iu.test(declaration.encoding)) throw new Error('Expected UTF-8 XML.');
	});
	parser.on('opentag', tag => {
		if (++elements > 120_000 || stack.length >= 128) throw new Error('XML structure exceeds the rehearsal limit.');
		const element = { name: tag.name, attributes: tag.attributes, children: [], text: '' };
		if (stack.length) stack[stack.length - 1]!.children.push(element);
		else root = element;
		stack.push(element);
	});
	const append = (text: string) => { if (stack.length) stack[stack.length - 1]!.text += text; };
	parser.on('text', append);
	parser.on('cdata', append);
	parser.on('closetag', () => { stack.pop(); });
	parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
	if (root?.name !== expectedRoot) throw new Error('Expected XML root ' + expectedRoot + '.');
	return root;
}

export function onlyChild(parent: SourceElement, name: string): SourceElement | undefined {
	const matches = parent.children.filter(item => item.name === name);
	if (matches.length > 1) throw new Error('Repeated ' + name + ' in ' + parent.name + '.');
	return matches[0];
}
