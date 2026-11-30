/**
 * HTML → markdown, for `web_fetch`.
 *
 * A deliberate hand-written converter: the project ships with zero runtime
 * dependencies, and the pages that matter (docs, blogs, issue trackers,
 * changelogs) use a small slice of HTML. When it cannot make sense of a page it
 * returns the text with the tags stripped, which degrades instead of failing.
 *
 * It parses tags with a stack rather than a DOM: no tree is built, no library is
 * loaded, and a malformed page closes what it can and keeps going.
 */
/* ------------------------------------------------------------------ */

const BLOCK_TAGS = new Set([
	"address", "article", "aside", "blockquote", "body", "dd", "details", "div", "dl", "dt",
	"fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
	"header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody",
	"td", "tfoot", "th", "thead", "tr", "ul",
]);
/** Dropped with their content: none of them is page text. */
const DROP_TAGS = new Set(["script", "style", "noscript", "svg", "canvas", "template", "iframe", "object", "head"]);
const VOID_TAGS = new Set([
	"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "del", "dfn", "em", "i", "ins", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"]);

/** Above this much nesting the converter falls back to plain text: an unclosed-tag
 * document otherwise makes the walk superlinear while blocking the event loop. */
const MAX_DEPTH = 512;

const ENTITIES: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
	hellip: "…", copy: "©", reg: "®", trade: "™", times: "×", divide: "÷", deg: "°",
	rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", laquo: "«", raquo: "»", middot: "·", bull: "•",
	larr: "←", rarr: "→", uarr: "↑", darr: "↓", euro: "€", pound: "£", yen: "¥", cent: "¢",
};

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
		if (body.startsWith("#x") || body.startsWith("#X")) {
			const code = Number.parseInt(body.slice(2), 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		if (body.startsWith("#")) {
			const code = Number.parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		return ENTITIES[body.toLowerCase()] ?? whole;
	});
}

interface OpenElement {
	name: string;
	/** Set for the elements whose inline content is collected before rendering. */
	buffer?: string[];
	/** Presentation of an inline element (`**`, `*`, …), applied when it closes. */
	mark?: boolean;
	/** Tag body, for `a` (href) and `img` (src/alt). */
	tagBody?: string;
}

/** Collapse whitespace the way a browser renders it, keeping paragraph breaks. */
function collapse(text: string): string {
	return text
		.replace(/[ \t\f\v\u00a0]+/g, " ")
		.replace(/ *\n */g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function attr(tagBody: string, name: string): string | undefined {
	const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tagBody);
	if (!match) return undefined;
	return decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
}

/** Resolve a possibly-relative URL against the page's base. */
function absolute(href: string, base: URL | undefined): string {
	try {
		return base ? new URL(href, base).href : href;
	} catch {
		return href;
	}
}

/**
 * Convert an HTML document to markdown.
 *
 * A small tolerant tokenizer, not a DOM. Text is always appended to the nearest
 * open element that collects content (a paragraph, heading, list item or `pre`
 * — or, when none is open, the document itself), so `<b>bold</b> plain text`
 * stays in order. Inline elements only decide *presentation*: they push a marker
 * when they open and wrap the text that arrived while they were open when they
 * close. Elements that are never page text (`script`, `style`, `nav` chrome is
 * kept on purpose — link text is often the answer) are dropped.
 *
 * Malformed markup degrades instead of throwing: past {@link MAX_DEPTH} nesting
 * the converter stops tracking structure and returns plain text, because an
 * unclosed-tag document otherwise makes the walk superlinear while blocking the
 * event loop.
 */
export function htmlToMarkdown(html: string, base?: string): string {
	let baseUrl: URL | undefined;
	if (base) {
		try {
			baseUrl = new URL(base);
		} catch {
			baseUrl = undefined;
		}
	}

	const stack: OpenElement[] = [];
	/** Output blocks, in document order. */
	const blocks: string[] = [];
	/** Text of the block being built (headings, paragraphs, list items). */
	let block: string[] = [];
	/** Raw character count held in `block`, cap for the block buffer. */
	let blockChars = 0;
	let listStack: { ordered: boolean; index: number }[] = [];

	const owner = (): string[] => {
		for (let i = stack.length - 1; i >= 0; i -= 1) {
			const buffer = stack[i]?.buffer;
			if (buffer) return buffer;
		}
		return block;
	};

	const append = (text: string): void => {
		if (!text) return;
		const buffer = owner();
		if (buffer === block) blockChars += text.length;
		buffer.push(text);
	};

	/** Close the current block: render it and start a new one. */
	const breakBlock = (): void => {
		const pending = collapse(block.join(""));
		block = [];
		blockChars = 0;
		if (pending) blocks.push(pending);
	};

	const lastBlock = (): string | undefined => blocks[blocks.length - 1];

	/** List items that continue the same list join the previous block. */
	function pushListItem(line: string, ordered: boolean): void {
		const previous = lastBlock();
		const continues = previous !== undefined && (ordered ? /^\d+\. /.test(previous) : previous.startsWith("- "));
		if (continues) blocks[blocks.length - 1] = `${previous}\n${line}`;
		else blocks.push(line);
	}

	let index = 0;
	const lower = html.toLowerCase();
	while (index < html.length) {
		const start = html.indexOf("<", index);
		if (start === -1) {
			append(decodeEntities(html.slice(index)));
			break;
		}
		if (start > index) append(decodeEntities(html.slice(index, start)));

		if (html.startsWith("<!--", start)) {
			const close = html.indexOf("-->", start + 4);
			index = close === -1 ? html.length : close + 3;
			continue;
		}
		if (html.startsWith("<!", start) || html.startsWith("<?", start)) {
			const close = html.indexOf(">", start);
			index = close === -1 ? html.length : close + 1;
			continue;
		}

		const end = findTagEnd(html, start + 1);
		if (end === -1) {
			append(decodeEntities(html.slice(start)));
			break;
		}
		const body = html.slice(start + 1, end);
		index = end + 1;

		const closing = body.startsWith("/");
		const nameMatch = /^\s*\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(body);
		if (!nameMatch?.[1]) continue;
		const name = nameMatch[1].toLowerCase();

		// Raw-text elements: their content is code, never markup.
		if (name === "script" || name === "style" || name === "template") {
			if (!closing) {
				const close = findRawTextEnd(lower, name, index);
				index = close === -1 ? html.length : close;
			}
			continue;
		}

		if (closing) {
			const at = findOnStack(stack, name);
			if (at === -1) continue;
			const opened = stack.splice(at);
			for (let i = opened.length - 1; i >= 0; i -= 1) {
				const element = opened[i];
				if (element) closeElement(element);
			}
			continue;
		}

		const selfClosing = body.trimEnd().endsWith("/");

		if (DROP_TAGS.has(name)) {
			if (!selfClosing) {
				const close = findRawTextEnd(lower, name, index);
				index = close === -1 ? html.length : close;
			}
			continue;
		}

		if (name === "br") {
			append("\n");
			continue;
		}
		if (VOID_TAGS.has(name)) {
			if (name === "img") {
				const src = attr(body, "src");
				if (src) {
					const alt = attr(body, "alt") ?? "";
					append(alt ? `![${alt}](${absolute(src, baseUrl)})` : "");
				}
			}
			continue;
		}

		if (INLINE_TAGS.has(name)) {
			if (selfClosing) continue;
			if (stack.length >= MAX_DEPTH) continue;
			// `code` inside `pre` is already a code block: adding backticks would
			// nest them inside the fence.
			const inPre = stack.some((element) => element.name === "pre");
			const mark = !inPre && (name === "strong" || name === "b" || name === "em" || name === "i" || name === "del" || name === "s" || name === "code" || name === "a");
			stack.push({ name, mark, tagBody: body, ...(mark ? { buffer: [] } : {}) });
			continue;
		}

		// Block element.
		if (name === "hr") {
			breakBlock();
			blocks.push("---");
			continue;
		}
		if (selfClosing) continue;
		if (stack.length >= MAX_DEPTH) {
			// Pathological nesting: stop tracking and let the remaining text through.
			for (const text of textOnly(html.slice(index))) blocks.push(text);
			index = html.length;
			break;
		}

		const headingLevel = /^h([1-6])$/.exec(name)?.[1];
		if (headingLevel) {
			breakBlock();
			stack.push({ name, buffer: [] });
			continue;
		}
		if (name === "pre") {
			breakBlock();
			stack.push({ name, buffer: [] });
			continue;
		}
		if (name === "ul" || name === "ol") {
			breakBlock();
			listStack.push({ ordered: name === "ol", index: 1 });
			stack.push({ name });
			continue;
		}
		if (name === "li" || name === "td" || name === "th") {
			// Lists and rows collect their own content, so the marker or separator is
			// decided by the parent instead of guessed at the leaf.
			stack.push({ name, buffer: [] });
			continue;
		}
		if (name === "p" || name === "dd" || name === "dt" || name === "summary" || name === "figcaption" || name === "blockquote") {
			breakBlock();
			stack.push({ name, buffer: [] });
			continue;
		}
		if (name === "table" || name === "thead" || name === "tbody" || name === "tfoot") {
			stack.push({ name });
			continue;
		}
		if (name === "tr") {
			breakBlock();
			stack.push({ name, buffer: [] });
			continue;
		}
		stack.push({ name });
	}

	while (stack.length > 0) {
		const element = stack.pop();
		if (element) closeElement(element);
	}
	breakBlock();

	return blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();

	/** Apply one element's closing behaviour (inline marks, block boundaries). */
	function closeElement(element: OpenElement): void {
		const inner = element.buffer === undefined ? undefined : element.buffer.join("");

		if (element.mark && inner !== undefined) {
			const text = collapse(inner);
			let rendered = text;
			switch (element.name) {
				case "strong": case "b":
					rendered = text ? `**${text}**` : "";
					break;
				case "em": case "i":
					rendered = text ? `*${text}*` : "";
					break;
				case "del": case "s":
					rendered = text ? `~~${text}~~` : "";
					break;
				case "code":
					rendered = text ? `\`${text.replace(/`/g, "'")}\`` : "";
					break;
				case "a": {
					const href = element.tagBody ? attr(element.tagBody, "href") : undefined;
					rendered = !text || !href || href.startsWith("#") || /^javascript:/i.test(href) ? text : `[${text}](${absolute(href, baseUrl)})`;
					break;
				}
				default:
					break;
			}
			append(rendered);
			return;
		}

		if (inner === undefined) return;
		const text = collapse(inner);
		const heading = /^h([1-6])$/.exec(element.name);
		if (heading?.[1]) {
			breakBlock();
			if (text) blocks.push(`${"#".repeat(Number(heading[1]))} ${text}`);
			return;
		}
		if (element.name === "pre") {
			const code = inner.replace(/^\n+/, "").replace(/\s+$/, "");
			breakBlock();
			if (code) blocks.push(`\`\`\`\n${code}\n\`\`\``);
			return;
		}
		if (element.name === "ul" || element.name === "ol") {
			const list = listStack.pop();
			if (list && text) {
				const marker = list.ordered ? `${list.index}. ` : "- ";
				// Nested list content is already markdown lines; indent it under the item.
				breakBlock();
				blocks.push(text.split("\n").map((line, i) => (i === 0 ? `${marker}${line}` : `  ${line}`)).join("\n"));
			} else if (text) {
				breakBlock();
				blocks.push(text);
			}
			return;
		}
		if (element.name === "li") {
			const list = listStack.at(-1);
			const marker = list ? (list.ordered ? `${list.index}. ` : "- ") : "";
			if (list?.ordered) list.index += 1;
			breakBlock();
			if (text) pushListItem(`${marker}${text.replace(/\n/g, "\n  ")}`, list?.ordered ?? false);
			return;
		}
		if (element.name === "td" || element.name === "th") {
			if (text) append(`${text} | `);
			return;
		}
		if (element.name === "tr") {
			const row = collapse(text).replace(/\s*\|\s*$/, "");
			if (row) blocks.push(row);
			return;
		}
		if (text) {
			breakBlock();
			blocks.push(text);
		}
	}
}

function findTagEnd(html: string, from: number): number {
	let quote: string | undefined;
	for (let i = from; i < html.length; i += 1) {
		const char = html[i];
		if (quote !== undefined) {
			if (char === quote) quote = undefined;
			continue;
		}
		if (char === '"' || char === "'") quote = char;
		else if (char === ">") return i;
	}
	return -1;
}

function findOnStack(stack: OpenElement[], name: string): number {
	for (let i = stack.length - 1; i >= 0; i -= 1) {
		if (stack[i]?.name === name) return i;
	}
	return -1;
}

function findRawTextEnd(lower: string, name: string, from: number): number {
	const prefix = `</${name}`;
	let at = lower.indexOf(prefix, from);
	while (at !== -1) {
		const next = lower[at + prefix.length];
		if (next === undefined || next === ">" || /\s/.test(next)) {
			const end = lower.indexOf(">", at);
			return end === -1 ? -1 : end + 1;
		}
		at = lower.indexOf(prefix, at + prefix.length);
	}
	return -1;
}

/** Last resort for pathological input: strip every tag, keep the text. */
function textOnly(html: string): string[] {
	return collapse(decodeEntities(html.replace(/<[^>]*>/g, " ")))
		.split("\n\n")
		.filter(Boolean);
}
