// SPDX-License-Identifier: AGPL-3.0-only
// ============================================================
//  tests/analyticsEvent.test.js — real unit tests for
//  src/index.js's _classifyUserAgent/_dataPointFromEvent, the two
//  pure functions behind the 2026-08-20 Analytics Engine review
//  (device/browser capture, country capture, blob/index mapping).
//  Added specifically because the whole review that day had to
//  reverse-engineer blob1/blob2/blob3's real mapping from live
//  production data, after wrong assumptions produced a confidently-
//  wrong first read of the Rage Click data (blob1 was assumed to be
//  `target`, but it's ALWAYS locale) — this pins that mapping down
//  so it can't silently drift again.
//
//  Both functions are pure (no Workers-runtime dependency — no KV,
//  no Durable Objects, just plain string/object logic), so a real
//  import + Node's own assert works fine; no Miniflare needed.
//
//  Run: node tests/analyticsEvent.test.js
// ============================================================

import { _classifyUserAgent, _classifyPlatform, _classifyAgent, _isVerifiedBot, _dataPointFromEvent, _classifyVisit, _feedbackHeading } from '../src/index.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); failed++; }
}
function expect(actual) {
  return {
    toBe:       (e) => { if (actual !== e) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
    toEqual:    (e) => { if (JSON.stringify(actual) !== JSON.stringify(e)) throw new Error(`Expected ${JSON.stringify(e)}, got ${JSON.stringify(actual)}`); },
  };
}

console.log('\n_classifyPlatform — OS and in-app browser buckets:');

test('HarmonyOS NEXT (ArkWeb: OpenHarmony, Chrome/132, no "Android") → harmonyos', () => {
  const ua = 'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 ArkWeb/5.0.0 Mobile';
  expect(_classifyPlatform(ua)).toEqual({ os: 'harmonyos', app: 'none' });
});

test('WeChat on Android → android / wechat', () => {
  const ua = 'Mozilla/5.0 (Linux; Android 13; V2148A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20231202 MicroMessenger/8.0.47.2560(0x28002F30) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN';
  expect(_classifyPlatform(ua)).toEqual({ os: 'android', app: 'wechat' });
});

test('WeChat on iPhone → ios / wechat; QQ app → qq; QQ Browser (MQQBrowser) is a browser, not the app', () => {
  expect(_classifyPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x1800322e) NetType/WIFI Language/zh_CN')).toEqual({ os: 'ios', app: 'wechat' });
  expect(_classifyPlatform('Mozilla/5.0 (Linux; Android 12; PEGM00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/98.0 Mobile Safari/537.36 V1_AND_SQ_9.0.0_5282_YYB_D QQ/9.0.0.14110 NetType/WIFI')).toEqual({ os: 'android', app: 'qq' });
  expect(_classifyPlatform('Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/89.0 MQQBrowser/14.0 Mobile Safari/537.36')).toEqual({ os: 'android', app: 'none' });
});

test('DingTalk on Windows, desktop Chrome on macOS / Linux / ChromeOS', () => {
  expect(_classifyPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0 Safari/537.36 DingTalk(7.6.0) nw')).toEqual({ os: 'windows', app: 'dingtalk' });
  expect(_classifyPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toEqual({ os: 'macos', app: 'none' });
  expect(_classifyPlatform('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toEqual({ os: 'linux', app: 'none' });
  expect(_classifyPlatform('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36')).toEqual({ os: 'chromeos', app: 'none' });
});

console.log('\n_classifyUserAgent — device/browser bucketing:');

test('iPhone Safari → mobile/safari', () => {
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'mobile', browser: 'safari' });
});

test('Android phone Chrome → mobile/chrome', () => {
  const ua = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'mobile', browser: 'chrome' });
});

test('Android tablet (no "Mobile" token) Chrome → tablet/chrome', () => {
  const ua = 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'tablet', browser: 'chrome' });
});

test('iPad classic UA → tablet/safari', () => {
  const ua = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'tablet', browser: 'safari' });
});

test('macOS Safari → desktop/safari', () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'desktop', browser: 'safari' });
});

test('Windows Chrome → desktop/chrome (Chrome UA also contains "Safari" — must not misclassify)', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'desktop', browser: 'chrome' });
});

test('Windows Edge → desktop/edge (Edge UA also contains "Chrome" and "Safari" — must not misclassify)', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Edg/125.0.0.0';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'desktop', browser: 'edge' });
});

test('Windows Firefox → desktop/firefox', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'desktop', browser: 'firefox' });
});

test('Windows Opera → desktop/opera (Opera UA also contains "Chrome" and "Safari" — must not misclassify)', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 OPR/110.0.0.0';
  expect(_classifyUserAgent(ua)).toEqual({ device: 'desktop', browser: 'opera' });
});

test('empty/missing UA does not throw — falls back to desktop/other', () => {
  expect(_classifyUserAgent('')).toEqual({ device: 'desktop', browser: 'other' });
  expect(_classifyUserAgent(undefined)).toEqual({ device: 'desktop', browser: 'other' });
});

console.log('\n_dataPointFromEvent — blob/index mapping (pins the real layout, see 2026-08-20 review):');

test('locale/tool/session ALWAYS land in blob1/blob2/blob3, in that fixed order', () => {
  const dp = _dataPointFromEvent('Tool Success', { locale: 'en', tool: 'merge', session: 'abc-123' });
  expect(dp.blobs[0]).toBe('en');
  expect(dp.blobs[1]).toBe('merge');
  expect(dp.blobs[2]).toBe('abc-123');
});

test('an event with no `tool` prop (e.g. Rage Click) still reserves blob2 as empty — never shifts other fields left', () => {
  // This is the exact mistake that produced a wrong first read of the Rage
  // Click data during the 2026-08-20 review: assuming blob1 was `target`
  // when Rage Click has no `tool`, so blob1 is (as always) locale, and
  // `target` actually lands in blob4 as "target=...".
  const dp = _dataPointFromEvent('Rage Click', { locale: 'en', session: 'abc-123', target: '#mergeBtn' });
  expect(dp.blobs[0]).toBe('en');       // locale
  expect(dp.blobs[1]).toBe('');         // tool — absent, but the SLOT is still reserved
  expect(dp.blobs[2]).toBe('abc-123');  // session
  expect(dp.blobs[3]).toBe('target=#mergeBtn');
});

test('numeric-looking prop values go into doubles, not blobs', () => {
  const dp = _dataPointFromEvent('Homepage Scroll Depth', { locale: 'en', session: 's1', depth: '75' });
  expect(dp.doubles[0]).toBe(75);
  expect(dp.blobs.some(b => b.includes('depth'))).toBe(false);
});

test('index1 carries the event name', () => {
  const dp = _dataPointFromEvent('Quick Retry', { locale: 'en', tool: 'pdf2jpg', session: 's1' });
  expect(dp.indexes[0]).toBe('Quick Retry');
});

// ── Summary ────────────────────────────────────────────────────

test('Tool Error with x_ context: country/device/browser/os/app keep blob5..9, the x_ fields come after', () => {
  // the order js/analytics.js + the handler produce: client props, then the server's
  const dp = _dataPointFromEvent('Tool Error', { locale: 'en', tool: 'compress', session: 's1', error_type: 'timeout',
    x_size: '10–50 MB', x_hidden: 'yes', x_acted: 'yes', country: 'IN', device: 'desktop', browser: 'edge', os: 'windows', app: 'none' });
  expect(dp.blobs).toEqual(['en', 'compress', 's1', 'error_type=timeout', 'country=IN', 'device=desktop', 'browser=edge',
    'os=windows', 'app=none', 'x_size=10–50 MB', 'x_hidden=yes', 'x_acted=yes']);
});

test('Rage Click with a tool: the tool takes its fixed slot, target stays blob4', () => {
  const dp = _dataPointFromEvent('Rage Click', { locale: 'en', tool: 'merge', session: 's2', target: '#dropZone', country: 'US', device: 'mobile', browser: 'chrome', os: 'android', app: 'none' });
  expect(dp.blobs.slice(0, 5)).toEqual(['en', 'merge', 's2', 'target=#dropZone', 'country=US']);
});

test('Tool Leave: the progress and the seconds are numbers — double1 and double2, nothing in the blobs past the server\'s', () => {
  const dp = _dataPointFromEvent('Tool Leave', { locale: 'fa', tool: 'ocr', session: 's4', x_pct: 30, x_after_s: 45, country: 'IR', device: 'desktop', browser: 'chrome', os: 'windows', app: 'none' });
  expect(dp.blobs).toEqual(['fa', 'ocr', 's4', 'country=IR', 'device=desktop', 'browser=chrome', 'os=windows', 'app=none']);
  expect(dp.doubles).toEqual([30, 45]);
});

// AI agents that say who they are (2026-11-24): ChatGPT's cloud browser signs
// its requests with Signature-Agent: "https://chatgpt.com"; Cloudflare names
// verified bots. Only when one is named does an event carry x_agent, so
// every other event keeps its blobs exactly as before.
test('a person: the event keeps its name; nothing automated is marked', () => {
  const props = { tool: 'merge', x_src: 'direct' };
  expect(_classifyVisit('Tool Open', props, null, undefined, 'China Telecom')).toBe('Tool Open');
  expect(JSON.stringify(props)).toBe(JSON.stringify({ tool: 'merge', x_src: 'direct' }));
});
test('automated visits are counted apart, under "Automated …" — webdriver, a verified bot, an agent', () => {
  const wd = { tool: 'merge', x_webdriver: 'yes' };
  expect(_classifyVisit('Tool Open', wd, null, undefined, '')).toBe('Automated Tool Open');
  expect(wd.x_kind).toBe('webdriver'); expect(wd.x_webdriver).toBe(undefined);
  const bot = { tool: 'merge' };
  expect(_classifyVisit('Tool Open', bot, null, 'Search Engine Crawler', '')).toBe('Automated Tool Open');
  expect(bot.x_kind).toBe('bot'); expect(bot.x_agent).toBe('bot:Search Engine Crawler');
  const ag = { tool: 'merge', x_webdriver: 'yes' };
  expect(_classifyVisit('Tool Success', ag, '"https://chatgpt.com"', undefined, '')).toBe('Automated Tool Success');
  expect(ag.x_kind).toBe('agent'); expect(ag.x_agent).toBe('chatgpt.com');
});
test('our own checks (X-PDFree-Check) are recorded apart from outside bots and agents; a malformed name is ignored', () => {
  const ci = { tool: 'merge', x_webdriver: 'yes' };
  expect(_classifyVisit('Tool Open', ci, null, undefined, 'Microsoft Corporation', 'corpus-diff')).toBe('Automated Tool Open');
  expect(ci.x_kind).toBe('check'); expect(ci.x_agent).toBe('ours:corpus-diff');
  const odd = { tool: 'merge' };
  expect(_classifyVisit('Tool Open', odd, null, undefined, '', 'Not A Name!')).toBe('Tool Open');
  expect(odd.x_kind).toBe(undefined);
});
test('a hosting network is a mark on a person\'s event, not "automated"; client-sent marks are thrown away', () => {
  const p = { tool: 'split', x_kind: 'fake', x_agent: 'fake', x_net: 'fake' };
  expect(_classifyVisit('Tool Open', p, null, undefined, 'Alibaba US Technology Co., Ltd.')).toBe('Tool Open');
  expect(p.x_net).toBe('hosting'); expect(p.x_kind).toBe(undefined); expect(p.x_agent).toBe(undefined);
  const q = { tool: 'split' };
  _classifyVisit('Tool Open', q, null, undefined, 'Deutsche Telekom AG');
  expect(q.x_net).toBe(undefined);
});
test('a feedback report from an agent or an automated browser says so in its heading; a person\'s does not', () => {
  expect(_feedbackHeading('error', 'merge', '', false)).toBe('⚠️ Error — merge');
  expect(_feedbackHeading('error', 'merge', 'chatgpt.com', true)).toBe('🤖 Agent (chatgpt.com) · ⚠️ Error — merge');
  expect(_feedbackHeading('bug', 'split', '', true)).toBe('🤖 Automated browser · 🐛 Bug — split');
});
test('Signature-Agent "https://chatgpt.com" (quotes and all) → chatgpt.com', () => {
  expect(_classifyAgent('"https://chatgpt.com"', undefined)).toBe('chatgpt.com');
});
test('another signed agent → its host, lower case; a malformed value → signed', () => {
  expect(_classifyAgent('"https://Agent.Example.org/bots"', undefined)).toBe('agent.example.org');
  expect(_classifyAgent('not a url', undefined)).toBe('signed');
});
test('no signature, a Cloudflare AI category → bot:<category>', () => {
  expect(_classifyAgent(null, 'AI Assistant')).toBe('bot:AI Assistant');
  expect(_classifyAgent(null, 'AI Search')).toBe('bot:AI Search');
});
// Week 1 (2026-11-26): "Security" scanners (103 Merge opens) and search-engine
// crawlers came in as agents and counted as people. Not agents, not people:
// their events are not written at all, as before #282.
test('other verified bots (Security, Search Engine Crawler) are no agent, and are bots to drop', () => {
  expect(_classifyAgent(null, 'Security')).toBe('');
  expect(_classifyAgent(null, 'Search Engine Crawler')).toBe('');
  expect(_isVerifiedBot(null, 'Security')).toBe(true);
  expect(_isVerifiedBot(null, 'Search Engine Crawler')).toBe(true);
});
test('a person, a signed agent and an AI category are not dropped', () => {
  expect(_isVerifiedBot(null, undefined)).toBe(false);
  expect(_isVerifiedBot('"https://chatgpt.com"', 'Security')).toBe(false);
  expect(_isVerifiedBot(null, 'AI Assistant')).toBe(false);
});
test('a person: no signature, no category → empty (no x_agent)', () => {
  expect(_classifyAgent(null, undefined)).toBe('');
  expect(_classifyAgent('', '')).toBe('');
});
test('x_agent goes after the server\'s blobs — Tool Open\'s is blob9', () => {
  const dp = _dataPointFromEvent('Tool Open', { locale: 'en', session: 's5', tool: 'merge', country: 'US', device: 'desktop', browser: 'chrome', os: 'linux', app: 'none', x_agent: 'chatgpt.com' });
  expect(dp.blobs).toEqual(['en', 'merge', 's5', 'country=US', 'device=desktop', 'browser=chrome', 'os=linux', 'app=none', 'x_agent=chatgpt.com']);
});

console.log(`\n${'─'.repeat(40)}`);
console.log(`Tests: ${passed + failed} | ✓ ${passed} | ${failed > 0 ? '✗ ' + failed : '0 failed'}`);
if (failed > 0) process.exit(1);
