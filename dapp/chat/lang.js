// English and Chinese in one room: the page's own words in the reader's language, and posts translated between the two.
// Translation is done by the browser on the reader's own device (Chrome and Edge on a computer), so no post is sent
// anywhere for it. A browser without that offers a link to a translation site instead, which the reader chooses to open.

export const zh = /^zh\b/i.test(globalThis.navigator?.languages?.[0] || globalThis.navigator?.language || '');
const MINE = zh ? 'zh' : 'en';

const WORDS = {
  'Go online': '显示在线', 'Sign in to go online': '签名后显示在线', '.wei name': '.wei 域名',
  'Tacit chat': 'Tacit 聊天', 'Connecting…': '连接中…', Live: '实时', 'Retrying…': '重试中…', 'Posts last 24 hours': '消息保留 24 小时',
  'Start the conversation': '开始聊天吧', 'Message…': '输入消息…', 'Connect wallet to chat': '连接钱包参与聊天', Send: '发送', 'Latest ↓': '最新 ↓', ' new ↓': ' 条新消息 ↓',
  'Posting takes 1 TAC or an NFT from the shop.': '发言需要持有 1 TAC 或商店里的 NFT。', 'Get TAC': '获取 TAC', Shop: '商店', 'TAC on Bitcoin? Prove it once': 'TAC 在比特币上？验证一次即可',
  'Make it yours': '个性化', 'Choose a picture': '选择头像', 'Set your .wei name': '设置 .wei 域名', 'Change .wei name': '更换 .wei 域名', 'Change picture': '更换头像',
  'Copy address': '复制地址', Copied: '已复制', Mention: '提及', 'End chat sign-ins': '退出所有聊天登录', 'Shown as online · hide me': '显示在线中 · 点击隐藏', 'Hidden from online · show me': '已隐身 · 点击显示',
  Online: '在线', ' online': ' 人在线', ' watching': ' 人围观', 'No one is showing as online.': '暂时没有人显示在线。', 'Show others you are here?': '让大家知道你在线？', 'Show me as online': '显示我在线', vault: '金库', 'No pool yet': '暂无资金池', '7 days': '近 7 天', 'since its first trade': '自首笔交易', inside: '个在库', 'Open vault': '打开金库', 'View in the shop': '去商店查看', 'in ETH': '以 ETH 计', 'Trade TAC': '交易 TAC', 'Sign in to show as online': '签名后显示在线', 'Showing as online takes 1 TAC or an NFT from the shop.': '显示在线需要持有 1 TAC 或商店里的 NFT。', 'Could not show you as online. It will try again.': '暂时无法显示在线，稍后自动重试。', 'Post on X': 'X 帖子', 'Picture or video on X': '图片或视频见 X', 'Tip TAC': '打赏 TAC', Reactions: '回应', 'Replying to ': '回复 ', Cancel: '取消', Picture: '图片',
  'A post that is gone': '原消息已删除', Reply: '回复', 'React with another emoji': '更多表情', 'Who reacted': '谁回应了', 'Delete your post': '删除我的消息', 'Delete your post?': '删除这条消息？',
  'Sign in once in your wallet. It is free and lasts a week.': '请在钱包中签名登录一次。免费，有效期一周。', 'Confirm in your wallet.': '请在钱包中确认。', 'Signature canceled.': '已取消签名。',
  Translate: '翻译', 'Translating…': '翻译中…', 'Hide translation': '收起译文', 'Translated on your device': '本机翻译', 'Translation did not work.': '翻译失败。',
};
export const t = (english) => (zh ? WORDS[english] || english : english);

const HAN = /\p{Script=Han}/u, KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u, ENGLISH = /[A-Za-z]{2,}(?:[\s,'’.!?-]+[A-Za-z]+)+|[A-Za-z]{5,}/;
// the words of a post, without what a translation should leave alone
const prose = (text) => String(text || '').replace(/https?:\/\/\S+|`[^`]*`|0x[0-9a-fA-F]+|@?[\w-]+\.g?wei\b|\$TAC\b|(?<![\w.])\/[a-z][\w/-]*/g, ' ');
export const languageOf = (text) => { const s = prose(text); return HAN.test(s) ? (KANA.test(s) ? '' : 'zh') : ENGLISH.test(s) ? 'en' : ''; };
// worth offering this reader a translation
export const foreign = (text) => { const l = languageOf(text); return !!l && l !== MINE; };
export const other = (l) => (l === 'zh' ? 'en' : 'zh');
export const myLanguage = MINE;

// ---- on the device ----
const pair = (from) => ({ sourceLanguage: from, targetLanguage: other(from) });
// 'available', 'downloadable' (the first press fetches the language pack), or '' where the browser cannot
export async function onDevice(from) {
  try { const a = await globalThis.Translator?.availability(pair(from)); return a && a !== 'unavailable' ? (a === 'available' ? 'available' : 'downloadable') : ''; } catch { return ''; }
}
const made = new Map(), done = new Map();
let told = () => {};
// how much of a language pack has arrived, 0 to 1: the first one takes minutes
export const onProgress = (fn) => { told = fn; };
// from a press the first time, as the browser asks
export async function translate(text, from) {
  const key = from + '\n' + text;
  if (done.has(key)) return done.get(key);
  const monitor = (m) => m.addEventListener('downloadprogress', (e) => told(from, e.loaded));
  if (!made.has(from)) made.set(from, globalThis.Translator.create({ ...pair(from), monitor }).catch((e) => { made.delete(from); throw e; }));
  const translator = await made.get(from), lines = [];
  for (const line of text.split('\n')) lines.push(line.trim() ? await translator.translate(line) : '');
  const out = lines.join('\n');
  if (done.size > 500) done.clear();
  done.set(key, out);
  return out;
}

// ---- otherwise ----
export const site = (text, from) => (zh
  ? `https://www.bing.com/translator?from=${from === 'zh' ? 'zh-Hans' : 'en'}&to=${from === 'zh' ? 'en' : 'zh-Hans'}&text=${encodeURIComponent(text)}`
  : `https://translate.google.com/?sl=${from === 'zh' ? 'zh-CN' : 'en'}&tl=${from === 'zh' ? 'en' : 'zh-CN'}&op=translate&text=${encodeURIComponent(text)}`);
