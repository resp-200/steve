#!/usr/bin/env node
// Verifies the web tools (features/web-tools.ts):
//
//   A. in-process: URL/scheme/credential policy, SSRF refusal table (IPv4,
//      IPv6, mapped IPv6, hostnames), HTML→markdown, provider formatting and
//      provider selection
//   B. against a local HTTP server: fetch, redirects (same origin ok, cross
//      origin refused), size/charset/content-type handling, timeouts
//   C. the plugin: `web_fetch` always registers, `web_search` only with a key
//
//   npm run build && node scripts/web-tools-test.mjs
//
// Nothing here touches the public internet: the local server stands in for a
// website, and `resolveHost` is pinned so the SSRF checks are deterministic.
import { createServer } from "node:http";
import process from "node:process";

const checks = [];
const check = (name, passed, detail = "") => {
	checks.push({ name, passed });
	process.stderr.write(`  ${passed ? "✓" : "✗"} ${name}${passed || !detail ? "" : ` — ${detail}`}\n`);
};

const failure = async (call) => {
	try {
		await call();
		return "";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
};

/* ----------------------- A. policy, in process -------------------------- */

async function policyChecks() {
	const web = await import("../dist/features/web/web-tools.js");

	check("只有 http(s) 能抓", (await failure(() => web.validateFetchUrl("file:///etc/passwd"))).includes("Only http and https"));
	check("file: 被拒绝", (await failure(() => web.validateFetchUrl("file:///etc/passwd"))).length > 0);
	check("URL 内嵌凭据被拒绝", (await failure(() => web.validateFetchUrl("https://user:pw@example.com/"))).includes("credentials"));
	check("相对 URL 被拒绝", (await failure(() => web.validateFetchUrl("/api/x"))).length > 0);
	check("超长 URL 被拒绝", (await failure(() => web.validateFetchUrl(`https://example.com/${"a".repeat(5000)}`))).includes("4096"));
	check("正常 https URL 通过", web.validateFetchUrl("https://example.com/a?b=1").host === "example.com");

	// --- SSRF: the table is the point, so every family gets a row -------------
	const privateIps = [
		"127.0.0.1", "127.1.2.3", "10.0.0.1", "172.16.0.1", "172.31.255.255",
		"192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
		"::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254",
	];
	const publicIps = ["8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.1", "11.0.0.1", "2606:4700::1111", "::ffff:8.8.8.8"];
	const missed = privateIps.filter((ip) => !web.isPrivateAddress(ip));
	const overblocked = publicIps.filter((ip) => web.isPrivateAddress(ip));
	check("内网/回环/链路本地 IP 一律判私有（含 169.254.169.254 与 IPv4-mapped IPv6）", missed.length === 0, missed.join(","));
	check("公网 IP 不被误判（172.15/172.32 边界）", overblocked.length === 0, overblocked.join(","));

	const resolvingTo = (addresses) => async () => addresses;
	const localhostMsg = await failure(() => web.assertPublicHost(new URL("http://localhost/"), resolvingTo(["10.0.0.1"])));
	check("localhost 直接拒绝（连解析都不做）", localhostMsg.includes("not a public hostname"), localhostMsg);
	const metaMsg = await failure(() => web.assertPublicHost(new URL("https://evil.example.com/"), resolvingTo(["169.254.169.254"])));
	check("解析到元数据地址被拒绝", metaMsg.includes("resolves to a private address"), metaMsg);
	const mixedMsg = await failure(() => web.assertPublicHost(new URL("https://mixed.example.com/"), resolvingTo(["8.8.8.8", "127.0.0.1"])));
	check("混合解析结果（公网+内网）整体拒绝", mixedMsg.includes("127.0.0.1"), mixedMsg);
	check("解析到公网放行", (await failure(() => web.assertPublicHost(new URL("https://ok.example.com/"), resolvingTo(["8.8.8.8"])))).length === 0);
	check("字面量内网 IP 被拒绝", (await failure(() => web.assertPublicHost(new URL("http://10.1.2.3/"), resolvingTo([])))).includes("private address"));
	check("DNS 解析失败给出可读错误", (await failure(() => web.assertPublicHost(new URL("https://nope.example.com/"), async () => { throw new Error("ENOTFOUND"); }))).includes("Could not resolve"));

	// --- HTML → markdown ------------------------------------------------------
	const md = (html) => web.htmlToMarkdown(html, "https://example.com/dir/page");
	check("标题转 #", md("<h2>Hello</h2>") === "## Hello", md("<h2>Hello</h2>"));
	check("段落与加粗", md("<p>a <b>b</b> c</p>") === "a **b** c", md("<p>a <b>b</b> c</p>"));
	check("相对链接按 base 解析", md('<p><a href="../x">go</a></p>') === "[go](https://example.com/x)", md('<p><a href="../x">go</a></p>'));
	check("javascript: 链接只留文字", md('<p><a href="javascript:alert(1)">x</a></p>') === "x", md('<p><a href="javascript:alert(1)">x</a></p>'));
	check("无序列表合并成紧凑列表", md("<ul><li>a</li><li>b</li></ul>") === "- a\n- b", JSON.stringify(md("<ul><li>a</li><li>b</li></ul>")));
	check("有序列表编号递增", md("<ol><li>a</li><li>b</li></ol>") === "1. a\n2. b", JSON.stringify(md("<ol><li>a</li><li>b</li></ol>")));
	check("代码块保留原文且只套一层围栏", md("<pre><code>a\n  b</code></pre>") === "```\na\n  b\n```", JSON.stringify(md("<pre><code>a\n  b</code></pre>")));
	check("表格按行拼接单元格", md("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>") === "A | B\n\n1 | 2", JSON.stringify(md("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>")));
	check("script/style/head 不泄漏", md("<head><title>T</title></head><body><script>var x=1</script><style>.a{}</style><p>keep</p></body>") === "keep");
	check("实体解码", md("<p>&amp; &lt; &gt; &nbsp; &#65;</p>") === "& < > A", md("<p>&amp; &lt; &gt; &nbsp; &#65;</p>"));
	check("未闭合标签不抛错", md("<div><p>a <b>bold<p>b").includes("a **bold**"), md("<div><p>a <b>bold<p>b"));
	check("超深嵌套降级成纯文本而不挂", md(`${"<div>".repeat(2000)}deep${"</div>".repeat(2000)}`) === "deep");
	check("空文档不抛错", md("") === "");

	// --- formatting / provider selection -------------------------------------
	const outcome = {
		answer: "The answer is 42.",
		sources: [
			{ url: "https://a.example.com/1", title: "First", snippet: "about 42", publishedAt: "2025-01-02" },
			{ url: "https://b.example.com/2" },
		],
		truncated: true,
	};
	const text = web.formatSearchOutput("q", outcome);
	check("搜索结果带 markdown 链接", text.includes("[First](https://a.example.com/1)"));
	check("无标题的来源用 hostname 兜底", text.includes("[b.example.com](https://b.example.com/2)"));
	check("截断时提示收窄查询", text.includes("Refine the query"));
	check("末尾要求引用来源", text.trimEnd().endsWith("Cite the relevant URLs above as markdown links in your answer."));
	check("无结果时说搜不到", web.formatSearchOutput("q", { sources: [], truncated: false }).startsWith('No results found for "q".'));

	check("搜索上限默认 8、天花板 20", web.WEB_SEARCH_MAX_RESULTS === 8 && web.WEB_SEARCH_RESULT_CEILING === 20);
	check("抓取输出上限 200 000 字符", web.WEB_FETCH_MAX_OUTPUT_CHARS === 200_000);

	// Provider selection is pure env inspection, so no network is involved.
	// Two tiers: nothing configured still searches (keyless), a key upgrades it.
	check("什么都不配也能搜（无 key 档）", web.resolveSearchProvider({})?.id === "duckduckgo");
	check("配了 key 就换成对应的 provider", web.resolveSearchProvider({ TAVILY_API_KEY: "k" })?.id === "tavily");
	check("key 优先于无 key 档", web.resolveSearchProvider({ EXA_API_KEY: "k" })?.id === "exa");
	check("WEB_SEARCH_PROVIDER 可显式指定", web.resolveSearchProvider({ EXA_API_KEY: "k", WEB_SEARCH_PROVIDER: "wikipedia" })?.id === "wikipedia");
	check("别名 ddg 可用", web.resolveSearchProvider({ WEB_SEARCH_PROVIDER: "ddg" })?.id === "duckduckgo");
	check("WEB_SEARCH_PROVIDER=none 关掉搜索", web.resolveSearchProvider({ TAVILY_API_KEY: "k", WEB_SEARCH_PROVIDER: "none" }) === undefined);
	const warnings = [];
	const unknown = web.resolveSearchProvider({ BRAVE_API_KEY: "k", WEB_SEARCH_PROVIDER: "bing" }, (m) => warnings.push(m));
	check("未知 provider 说明并继续", unknown === undefined && warnings.some((m) => m.includes("unknown")), warnings.join(";"));
	const noKey = [];
	const namedWithoutKey = web.resolveSearchProvider({ WEB_SEARCH_PROVIDER: "brave" }, (m) => noKey.push(m));
	check("点名但要 key 而没 key：不偷偷换别的", namedWithoutKey === undefined && noKey.some((m) => m.includes("BRAVE_API_KEY")), noKey.join(";"));
	const keyless = web.createWebTools({ provider: web.duckduckgoProvider });
	check("无 key provider 也注册 web_search", keyless.map((t) => t.name).join(",") === "web_search,web_fetch");
	check("搜索描述会说明当前数据源", keyless[0].description.includes("DuckDuckGo"), keyless[0].description.slice(0, 80));
	const wikiTool = web.createWebTools({ provider: web.wikipediaProvider })[0];
	check("百科源额外提醒它没有时效信息", wikiTool.description.includes("encyclopedia"));
	check("没有 provider 时只注册 web_fetch", web.createWebTools({}).map((t) => t.name).join(",") === "web_fetch");
	const both = web.createWebTools({ provider: web.tavilyProvider });
	check("有 provider 时两个工具都在", both.map((t) => t.name).join(",") === "web_search,web_fetch");
	check("两个工具都不需要审批", both.every((tool) => tool.permission === "auto"));
}

/* ------------------ A2. search sources, parsed offline ------------------ */

// The shapes below are copied from what each endpoint actually returns, so a
// silent change in their format shows up here rather than as empty results.
async function searchSourceChecks() {
	const web = await import("../dist/features/web/web-tools.js");

	// Wikipedia: snippets arrive as highlighted HTML, titles URL-encoded.
	const zh = {
		query: {
			search: [
				{ title: "曹操", snippet: '<span class="searchmatch">曹操</span>，字孟德，沛國譙縣人。', timestamp: "2024-05-01T12:00:00Z" },
				{ title: "赤壁之戰", snippet: "<b>曹操</b>&amp;孫劉聯軍" },
			],
		},
	};
	const originalFetch = globalThis.fetch;
	const answerJson = (data) => async (url) => {
		const host = new URL(String(url)).hostname;
		const hits = host.startsWith("zh") ? zh.query.search : [];
		return { ok: true, status: 200, json: async () => ({ query: { search: hits } }) };
	};
	globalThis.fetch = answerJson();
	const wiki = await web.wikipediaProvider.search("曹操", 5, AbortSignal.timeout(1000));
	check("维基中文结果排在前", wiki.sources[0]?.url === "https://zh.wikipedia.org/wiki/%E6%9B%B9%E6%93%8D", wiki.sources[0]?.url);
	check("维基摘要去掉高亮标签、还原实体", wiki.sources[1]?.snippet?.replace(/\s/g, "") === "曹操&孫劉聯軍", wiki.sources[1]?.snippet);
	check("维基摘要无残留标签", !wiki.sources.some((s) => /<[^>]+>/.test(s.snippet ?? "")));
	check("维基保留时间戳（只到日）", wiki.sources[0]?.publishedAt === "2024-05-01", wiki.sources[0]?.publishedAt);
	globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ query: { search: [] } }) });
	check("维基没结果时返回空表", (await web.wikipediaProvider.search("no-such-thing", 5, AbortSignal.timeout(1000))).sources.length === 0);

	// DDG's real payload: rows are `[{ first: 1 }, { result: ... }]` with ads flagged.
	const payload = {
		results: [
			{ first: 1 },
			{ result: { title: "Sponsored", u: "https://ad.example.com/", snippet: "buy", first: 1, is_ad: true } },
			{ result: { title: "<b>Node</b> fetch timeout", u: "//duckduckgo.com/l/?uddg=https%3A%2F%2Fstackoverflow.com%2Fq%2F1&rut=x", snippet: "Use AbortSignal.<b>timeout</b>()" } },
		],
	};

	const ddg = web.ddgSources(payload, 5);
	check("DDG 广告被丢掉", ddg.sources.every((s) => !s.url.includes("ad.example.com")), JSON.stringify(ddg.sources.map((s) => s.url)));
	check("DDG 跳转壳被拆成真实地址", ddg.sources[0]?.url === "https://stackoverflow.com/q/1", ddg.sources[0]?.url);
	check("DDG 去高亮标签", ddg.sources[0]?.title === "Node fetch timeout" && ddg.sources[0]?.snippet === "Use AbortSignal.timeout()", ddg.sources[0]?.title);
	// Two entries exist, one of them an ad: the cap is applied after the ad is gone.
	const more = { results: [{ result: { title: "a", u: "https://a.example.com/" } }, { result: { title: "b", u: "https://b.example.com/" } }] };
	check("DDG 按上限截断并标注", web.ddgSources(more, 1).truncated === true && web.ddgSources(more, 2).truncated === false);
	check("DDG 截断只在过滤后计数", web.ddgSources(payload, 1).truncated === false);
	check("DDG 空载荷不炸", web.ddgSources({}, 5).sources.length === 0 && web.ddgSources(null, 5).sources.length === 0);

	// The bot-challenge page: a 2xx with no results in it must not read as "no matches".
	globalThis.fetch = async () => ({ ok: true, status: 202, text: async () => '<div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>' });
	const blocked = await failure(() => web.duckduckgoProvider.search("x", 5, AbortSignal.timeout(1000)));
	check("DDG 被限流时说清是限流并给出退路", blocked.includes("rate-limiting") && blocked.includes("WEB_SEARCH_PROVIDER=wikipedia"), blocked);

	// A page shell without the endpoint token is a layout change, not a failure to report as empty.
	globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '<html><body><a class="result__a" href="/x">a</a></body></html>' });
	const moved = await failure(() => web.duckduckgoProvider.search("x", 5, AbortSignal.timeout(1000)));
	check("DDG 页面改版时不静默返回空", moved.includes("layout may have changed"), moved);
	globalThis.fetch = originalFetch;
}

/* -------------------- B. fetch against a local server ------------------- */

async function serve() {
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		const path = url.pathname;
		if (path === "/page") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			response.end("<html><body><h1>Title</h1><p>Hello <b>world</b></p></body></html>");
			return;
		}
		if (path === "/plain") {
			response.writeHead(200, { "content-type": "text/plain" });
			response.end("plain text body");
			return;
		}
		if (path === "/greek") {
			response.writeHead(200, { "content-type": "text/plain; charset=iso-8859-7" });
			response.end(Buffer.from([0xe1, 0xe2, 0xe3]));
			return;
		}
		if (path === "/binary") {
			response.writeHead(200, { "content-type": "application/pdf" });
			response.end("%PDF-1.4");
			return;
		}
		if (path === "/big") {
			response.writeHead(200, { "content-type": "text/plain" });
			response.end("x".repeat(50_000));
			return;
		}
		if (path === "/same-origin") {
			response.writeHead(302, { location: "/page" });
			response.end();
			return;
		}
		if (path === "/cross-origin") {
			response.writeHead(302, { location: "http://example.com/elsewhere" });
			response.end();
			return;
		}
		if (path === "/loop") {
			response.writeHead(302, { location: "/loop" });
			response.end();
			return;
		}
		if (path === "/missing") {
			response.writeHead(404, { "content-type": "text/plain" });
			response.end("nope");
			return;
		}
		if (path === "/slow") {
			setTimeout(() => {
				response.writeHead(200, { "content-type": "text/plain" });
				response.end("late");
			}, 2_000);
			return;
		}
		response.writeHead(500, { "content-type": "text/plain" });
		response.end("unknown path");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	return { server, origin: `http://127.0.0.1:${port}` };
}

async function fetchChecks(origin) {
	const web = await import("../dist/features/web/web-tools.js");
	// The local server IS a private address, so these checks opt in explicitly —
	// that is the same switch production never sets.
	const opts = { allowPrivateHosts: true, timeoutMs: 3_000 };

	const page = await web.fetchUrl(`${origin}/page`, opts);
	check("抓取 HTML 转成 markdown", page.text === "# Title\n\nHello **world**", JSON.stringify(page.text));
	check("抓取结果记录状态码与类型", page.status === 200 && page.contentType.startsWith("text/html"));
	check("抓取输出带出处头", web.formatFetchOutput(page).startsWith(`Fetched ${origin}/page (HTTP 200`));

	const plain = await web.fetchUrl(`${origin}/plain`, opts);
	check("纯文本原样返回", plain.text === "plain text body", plain.text);
	check("非 UTF-8 按 charset 解码", (await web.fetchUrl(`${origin}/greek`, opts)).text === "αβγ");

	check("二进制类型被拒绝", (await failure(() => web.fetchUrl(`${origin}/binary`, opts))).includes("web_fetch reads HTML and text only"));
	check("404 给出状态码", (await failure(() => web.fetchUrl(`${origin}/missing`, opts))).includes("HTTP 404"));

	const big = await web.fetchUrl(`${origin}/big`, { ...opts, maxOutputChars: 100 });
	check("输出按字符上限截断并标注", big.truncated && big.text.length === 100);
	check("截断时附带提示", web.formatFetchOutput(big).includes("Content truncated"));

	const redirected = await web.fetchUrl(`${origin}/same-origin`, opts);
	check("同源重定向被跟随", redirected.url.endsWith("/page") && redirected.text.includes("# Title"));
	check("跨域重定向被拒绝", (await failure(() => web.fetchUrl(`${origin}/cross-origin`, opts))).includes("another origin"));
	check("重定向环路被截断", (await failure(() => web.fetchUrl(`${origin}/loop`, opts))).includes("redirects"));
	check("超时给出可读错误", (await failure(() => web.fetchUrl(`${origin}/slow`, { ...opts, timeoutMs: 150 }))).includes("timed out"));

	// SSRF end to end: the same URL that works with the switch on must fail with it off.
	check("默认拒绝内网地址（即使服务真的在跑）", (await failure(() => web.fetchUrl(`${origin}/page`, { timeoutMs: 3_000 }))).includes("Private-network"));

	// The tool contract is "throw to fail": a returned result always reads as success
	// to the model, so a failure must reach it as a thrown error, never as content.
	const tool = web.createWebTools({ ...opts, allowPrivateHosts: true }).find((entry) => entry.name === "web_fetch");
	const strict = web.createWebTools({ timeoutMs: 3_000 }).find((entry) => entry.name === "web_fetch");
	const thrown = async (params) => {
		try {
			await tool.execute("call", params, new AbortController().signal);
			return "（没有抛错，工具被当成功了）";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	};
	check("工具失败时抛错，而不是把错误包成结果", (await thrown({ url: `${origin}/missing` })).includes("HTTP 404"));
	const strictThrown = async (params) => {
		try {
			await strict.execute("call", params, new AbortController().signal);
			return "（没有抛错，工具被当成功了）";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	};
	check("工具拒绝内网地址时抛错", (await strictThrown({ url: `${origin}/page` })).includes("Private-network"));
	check("空参数抛错", (await thrown({ url: "   " })).includes("non-empty string"));
	const primary = web.createWebTools({ ...opts, provider: web.wikipediaProvider }).find((entry) => entry.name === "web_search");
	try {
		await primary.execute("call", { query: "" }, new AbortController().signal);
		check("web_search 空 query 抛错", false, "（没有抛错）");
	} catch (error) {
		check("web_search 空 query 抛错", String(error).includes("non-empty string"));
	}
	// The signal handed to the tool cancels the request: a stop must not leave it running.
	const controller = new AbortController();
	const slow = web.createWebTools({ ...opts, timeoutMs: 10_000 }).find((entry) => entry.name === "web_fetch");
	const pending = slow.execute("call", { url: `${origin}/slow` }, controller.signal);
	controller.abort();
	check("调用方中止时工具抛错并说明是取消", (await pending.then(() => "（没有抛错）", (error) => String(error))).includes("cancel"));
}

/* --------------------------- C. the plugin ------------------------------ */

async function pluginChecks() {
	const { webTools } = await import("../dist/extensions/builtin/web-tools.js");
	const load = async (env) => {
		const saved = {};
		for (const key of ["WEB_SEARCH_PROVIDER", "TAVILY_API_KEY", "EXA_API_KEY", "BRAVE_API_KEY"]) {
			saved[key] = process.env[key];
			delete process.env[key];
		}
		Object.assign(process.env, env);
		const tools = [];
		const surfaces = new Map();
		const admin = { provide: (id, surface) => surfaces.set(id, surface), get: (id) => surfaces.get(id) };
		webTools({ ctx: { log: () => {}, admin }, registerTool: (tool) => tools.push(tool) });
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return tools.map((tool) => tool.name).sort().join(",");
	};
	check("无 key：插件也注册两个工具（无 key 档）", (await load({})) === "web_fetch,web_search");
	check("有 key：插件注册两个工具", (await load({ TAVILY_API_KEY: "k" })) === "web_fetch,web_search");
	check("显式关闭时只注册 web_fetch", (await load({ WEB_SEARCH_PROVIDER: "none" })) === "web_fetch");

	// The console's view of the config comes from the plugin, never from the entry
	// importing the capability — the same boundary arch:test enforces.
	const surfaces = new Map();
	const admin = { provide: (id, surface) => surfaces.set(id, surface), get: (id) => surfaces.get(id) };
	webTools({ ctx: { log: () => {}, admin }, registerTool: () => {} });
	const surface = surfaces.get("search");
	check("插件把搜索设置交给控制台（ctx.admin.provide）", surface !== undefined);
	check("交出去的就是控制台要的形状", typeof surface?.view === "function" && typeof surface?.probe === "function");
}


/* ------------- D. settings apply without restarting the process --------- */

/**
 * The reported bug: a Tavily key sat in `~/.steve/.env`, and both the console and
 * the tool answered "not configured" — because the serve process never loads that
 * file into its own `process.env`. These checks pin the contract: the file is the
 * source of truth, the tool re-resolves per call, and the key travels with the
 * provider that found it.
 */
async function hotConfigChecks() {
	const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { webTools } = await import("../dist/extensions/builtin/web-tools.js");

	const home = await mkdtemp(join(tmpdir(), "steve-web-config-"));
	const savedHome = process.env.STEVE_HOME;
	const savedEnv = {};
	for (const key of ["WEB_SEARCH_PROVIDER", "TAVILY_API_KEY", "EXA_API_KEY", "BRAVE_API_KEY"]) {
		savedEnv[key] = process.env[key];
		delete process.env[key];
	}
	process.env.STEVE_HOME = home;
	const realFetch = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push({ url: String(url), init });
		return new Response(JSON.stringify({ results: [], answer: null }), { status: 200, headers: { "content-type": "application/json" } });
	};
	const boot = () => {
		const tools = [];
		const surfaces = new Map();
		const admin = { provide: (id, surface) => surfaces.set(id, surface), get: (id) => surfaces.get(id) };
		webTools({ ctx: { log: () => {}, admin }, registerTool: (tool) => tools.push(tool) });
		return { tools, surface: surfaces.get("search") };
	};
	try {
		const { tools, surface } = boot();
		const search = tools.find((tool) => tool.name === "web_search");
		const tavily = () => surface?.view().providers.find((provider) => provider.id === "tavily");
		check("空 HOME：控制台看到的 Tavily 状态是未配置", tavily()?.hasKey === false);

		// The console saves a key after the process booted. No restart.
		await surface.save({ keys: { tavily: "tvly-from-console" }, provider: "tavily" });
		check("控制台保存后立刻显示已配置", tavily()?.hasKey === true);
		await search.execute("call", { query: "hot swap" });
		const first = calls.at(-1);
		check("不重启就把下一次查询发到 Tavily", String(first?.url).includes("api.tavily.com"), first?.url);
		check("用的是刚写入文件的那把 key", String(first?.init?.headers?.authorization ?? "").includes("tvly-from-console"));

		// Clearing the key must be visible too: a pinned provider with no key says so
		// instead of silently falling back — that silent fallback is what made the
		// setting look "lost".
		await surface.clear("tavily");
		check("清空 key 后控制台显示未配置", tavily()?.hasKey === false);
		const cleared = await failure(() => search.execute("call", { query: "after clear" }));
		check("清空 key 后查询说明没有 search provider", cleared.includes("no search provider is configured any more"), cleared);

		// The user's exact case: the key is on disk and was there all along, but the
		// process environment never received it.
		await writeFile(join(home, ".env"), "TAVILY_API_KEY=tvly-already-on-disk\n", "utf8");
		const again = boot();
		check("盘上有 key、进程环境里没有：控制台也显示已配置", again.surface?.view().providers.find((provider) => provider.id === "tavily")?.hasKey === true);
		await again.tools.find((tool) => tool.name === "web_search").execute("call", { query: "disk key" });
		const second = calls.at(-1);
		check("盘上的 key 直接可用（不用重启）", String(second?.url).includes("api.tavily.com"), second?.url);
		check("盘上的 key 被带上", String(second?.init?.headers?.authorization ?? "").includes("tvly-already-on-disk"));
	} finally {
		globalThis.fetch = realFetch;
		if (savedHome === undefined) delete process.env.STEVE_HOME;
		else process.env.STEVE_HOME = savedHome;
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(home, { recursive: true, force: true });
	}
}

/* -------------------------------- run ---------------------------------- */

const { server, origin } = await serve();
try {
	await policyChecks();
	await searchSourceChecks();
	await fetchChecks(origin);
	await pluginChecks();
	await hotConfigChecks();
} finally {
	server.close();
}

const failed = checks.filter((entry) => !entry.passed);
process.stderr.write(`\n${checks.length - failed.length}/${checks.length} checks passed\n`);
if (failed.length > 0) {
	process.stderr.write(`failed:\n${failed.map((entry) => `  - ${entry.name}`).join("\n")}\n`);
	process.exit(1);
}
