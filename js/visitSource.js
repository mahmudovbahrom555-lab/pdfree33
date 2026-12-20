// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  js/visitSource.js — where a visit came from, as a category
//
//  Owner, 2026-12-20: is AI bringing people? Cloudflare Web Analytics showed
//  chatgpt.com beside Bing, but it misses most visits (its script is blocked
//  in China and by ad blockers) and can't tell which source ends in a result.
//  So Tool Open carries one category — the kind of site and, for search
//  engines, AI assistants and social sites, its name (for example
//  "ai:chatgpt", "search:bing", "direct"). Worked out here, in the browser,
//  from the referring site's host and a utm_source an assistant adds; the
//  address, the search words and anything typed there are never read or
//  sent. A site not on the lists below is only "other".
// ============================================================

// host suffix → category; the first match wins
const _SOURCES = [
  ['chatgpt.com', 'ai:chatgpt'], ['chat.openai.com', 'ai:chatgpt'], ['openai.com', 'ai:chatgpt'],
  ['perplexity.ai', 'ai:perplexity'], ['copilot.microsoft.com', 'ai:copilot'],
  ['gemini.google.com', 'ai:gemini'], ['claude.ai', 'ai:claude'],
  ['deepseek.com', 'ai:deepseek'], ['doubao.com', 'ai:doubao'],
  ['kimi.moonshot.cn', 'ai:kimi'], ['kimi.com', 'ai:kimi'],
  ['yuanbao.tencent.com', 'ai:yuanbao'], ['tongyi.aliyun.com', 'ai:qwen'], ['qianwen.com', 'ai:qwen'],
  ['you.com', 'ai:you'], ['poe.com', 'ai:poe'], ['meta.ai', 'ai:meta'], ['grok.com', 'ai:grok'],
  ['ntp.msn.com', 'search:msn'], ['msn.com', 'search:msn'],
  ['bing.com', 'search:bing'], ['baidu.com', 'search:baidu'], ['duckduckgo.com', 'search:duckduckgo'],
  ['yandex.ru', 'search:yandex'], ['yandex.com', 'search:yandex'], ['sogou.com', 'search:sogou'],
  ['so.com', 'search:360'], ['naver.com', 'search:naver'], ['yahoo.com', 'search:yahoo'],
  ['yahoo.co.jp', 'search:yahoo'], ['ecosia.org', 'search:ecosia'], ['search.brave.com', 'search:brave'],
  ['weixin.qq.com', 'social:wechat'], ['reddit.com', 'social:reddit'], ['t.co', 'social:x'], ['x.com', 'social:x'],
  ['twitter.com', 'social:x'], ['facebook.com', 'social:facebook'], ['youtube.com', 'social:youtube'],
  ['zhihu.com', 'social:zhihu'], ['bilibili.com', 'social:bilibili'], ['xiaohongshu.com', 'social:xiaohongshu'],
  ['weibo.com', 'social:weibo'], ['t.me', 'social:telegram'], ['linkedin.com', 'social:linkedin'],
  ['github.com', 'dev:github'],
];
const _GOOGLE = /(^|\.)google\.[a-z.]+$/;   // google.com, google.co.jp, …

function _byHost(host) {
  for (const [suffix, source] of _SOURCES) if (host === suffix || host.endsWith('.' + suffix)) return source;
  return _GOOGLE.test(host) ? 'search:google' : null;   // after the list: gemini.google.com is AI
}

/**
 * The visit's source category, from the referrer, the page's query string
 * and the page's own host. 'direct' with no referrer, 'internal' from a page
 * of this site, 'other' for any site not listed.
 */
export function visitSource(referrer, search, ownHost) {
  try {
    // an assistant's own mark on the link it gave (ChatGPT adds utm_source=chatgpt.com)
    const utm = new URLSearchParams(search || '').get('utm_source');
    const tagged = utm && _byHost(utm.toLowerCase().replace(/^https?:\/\//, '').split('/')[0]);
    if (tagged) return tagged;
    if (!referrer) return 'direct';
    const host = new URL(referrer).hostname.toLowerCase();
    if (host === ownHost || host === 'www.' + ownHost || 'www.' + host === ownHost) return 'internal';
    return _byHost(host) || 'other';
  } catch {
    return 'other';
  }
}
