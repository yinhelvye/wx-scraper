import { load } from "cheerio";
import { Failure } from "./security";
import { origins, type Site } from "./upstream";

export function source(site: Site, value: string) {
  if (site !== "wechat") {
    if (!/^[1-9]\d{0,19}$/.test(value)) throw new Failure(400, "模板编号无效");
    return origins[site] + (site === "135" ? `/editor_styles/${value}?preview=1` : `/material/tpl/${value}.html`);
  }
  let url;
  try { url = new URL(value); } catch { throw new Failure(400, "文章链接无效"); }
  if (url.origin !== origins.wechat || url.username || url.password ||
      !/^\/s(?:\/[\w-]+)?$/.test(url.pathname) || (url.pathname === "/s" && !url.searchParams.has("__biz"))) {
    throw new Failure(400, "仅支持公众号文章链接");
  }
  url.hash = "";
  return url.href;
}

const safeTags = new Set("section div p span strong b i em u s h1 h2 h3 h4 h5 h6 ol ul li blockquote table thead tbody tr td th pre code hr br img".split(" "));
const imageHosts = ["mmbiz.qpic.cn", "mmbiz.qlogo.cn", "www.135editor.com", "image.135editor.com", "bj.96weixin.com", "img.96weixin.com"];
function imageUrl(value: string | undefined, base: string) {
  if (!value?.trim()) return;
  try {
    const url = new URL(value, base);
    if (url.protocol === "https:" && imageHosts.includes(url.hostname) && !url.port && !url.username && !url.password) return url.href;
  } catch { return; }
}

function styles(raw: string) {
  return raw.split(";").map(x => x.trim()).filter(x =>
    /^(?:color|background-color|text-align|font-size|font-weight|line-height|width|max-width|margin|padding|border-radius)\s*:\s*(?:#[\da-f]{3,8}|[\w .%,-]+|rgba?\([\d., %]+\))$/i.test(x)
  ).join(";");
}

function clean(html: string, base: string) {
  const $ = load(html, {}, false);
  $("script,style,iframe,object,embed,template,svg,math,form,noscript").remove();
  $("*").each((_, element) => {
    if (!("tagName" in element)) return;
    const node = $(element);
    if (!safeTags.has(element.tagName)) {
      node.replaceWith(node.contents());
      return;
    }
    const style = styles(node.attr("style") ?? "");
    const src = imageUrl(node.attr("data-src"), base) ?? imageUrl(node.attr("src"), base);
    for (const name of Object.keys(element.attribs)) node.removeAttr(name);
    if (style) node.attr("style", style);
    if (element.tagName === "img") {
      if (src) node.attr("src", src);
      else node.remove();
    }
  });
  if (!$.root().text().replace(/[\s\u200b-\u200d\ufeff]/g, "") && !$("img[src]").length) return "";
  const result = $.html();
  if (Buffer.byteLength(result) > 512000) throw new Failure(413, "正文过大");
  return result;
}

// 在建 DOM 前限制标记总量与嵌套深度，避免深层节点导致序列化栈溢出。
function checkMarkup(html: string) {
  if (Buffer.byteLength(html) > 2_000_000 || (html.match(/</g)?.length ?? 0) > 25000) {
    throw new Failure(413, "页面过大");
  }
  let depth = 0;
  for (const tag of html.matchAll(/<(\/?)([a-z][\w-]*)\b/gi)) {
    if (tag[1]) depth = Math.max(0, depth - 1);
    else if (!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(tag[2])) depth++;
    if (depth > 256) throw new Failure(413, "页面嵌套过深");
  }
}

export function article(site: Site, url: string, text: string) {
  checkMarkup(text);
  if (/该内容已被发布者删除|内容已被删除|此内容因违规无法查看/.test(text)) throw new Failure(422, "页面不可用");
  const selector = { "135": "#fullpage", "96": ".detail_block", wechat: ".rich_media_content" }[site];
  function select(html: string) {
    const $ = load(html);
    const nodes = $(selector);
    if (nodes.length > 1) throw new Failure(422, "正文不唯一");
    return nodes.length ? clean(nodes.html() ?? "", url) : "";
  }
  const main = select(text);
  if (main) return main;
  // 只解析独立 JSON 赋值，不执行网页脚本，也不回退到整个页面。
  const $ = load(text);
  const candidates = new Set<string>();
  for (const script of $("script").slice(0, 16).toArray()) {
    const raw = $(script).text().trim();
    const match = /^var\s+data\s*=\s*([\s\S]+)$/.exec(raw);
    if (!match) continue;
    let value;
    try { value = JSON.parse(match[1].replace(/;$/, "")); } catch { continue; }
    if (typeof value?.content !== "string") continue;
    checkMarkup(value.content);
    const content = select(value.content);
    if (content) candidates.add(content);
  }
  if (candidates.size !== 1) throw new Failure(422, "未找到唯一有效正文");
  return [...candidates][0];
}
