// SPDX-License-Identifier: AGPL-3.0-only
// js/visitSource.js — a visit's source as a category only (2026-12-20)
import { visitSource } from '../js/visitSource.js';

let passed = 0, failed = 0;
function eq(name, got, want) {
  if (got === want) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}: got ${got}, want ${want}`); }
}
const H = 'pdfree.io';
console.log('\nvisitSource:');
eq('no referrer → direct', visitSource('', '', H), 'direct');
eq('ChatGPT by utm_source, no referrer', visitSource('', '?utm_source=chatgpt.com', H), 'ai:chatgpt');
eq('chatgpt.com referrer', visitSource('https://chatgpt.com/', '', H), 'ai:chatgpt');
eq('Perplexity', visitSource('https://www.perplexity.ai/search/abc', '', H), 'ai:perplexity');
eq('DeepSeek chat', visitSource('https://chat.deepseek.com/a/chat/s/1', '', H), 'ai:deepseek');
eq('Doubao', visitSource('https://www.doubao.com/chat/', '', H), 'ai:doubao');
eq('Gemini is AI, not Google search', visitSource('https://gemini.google.com/app', '', H), 'ai:gemini');
eq('Google, any country', visitSource('https://www.google.co.jp/', '', H), 'search:google');
eq('cn.bing.com', visitSource('https://cn.bing.com/', '', H), 'search:bing');
eq('Edge new tab (MSN)', visitSource('https://ntp.msn.com/', '', H), 'search:msn');
eq('Baidu', visitSource('https://www.baidu.com/link?url=x', '', H), 'search:baidu');
eq('WeChat articles', visitSource('https://mp.weixin.qq.com/s/xyz', '', H), 'social:wechat');
eq('QQ mail is not WeChat', visitSource('https://mail.qq.com/', '', H), 'other');
eq('a page of this site', visitSource('https://pdfree.io/zh/', '', H), 'internal');
eq('www. of this site', visitSource('https://www.pdfree.io/', '', H), 'internal');
eq('an unlisted site: "other", never its name', visitSource('https://example.org/some/page?q=secret', '', H), 'other');
eq('a lookalike host is not ChatGPT', visitSource('https://notchatgpt.com/', '', H), 'other');
eq('an unknown utm_source is ignored', visitSource('', '?utm_source=newsletter', H), 'direct');
eq('a broken referrer', visitSource('not a url', '', H), 'other');
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
