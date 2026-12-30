/**
 * ChordFlow 语言包。
 *
 * 双轨并存（迁移期）：
 * 1. 符号键轨（新）：t('pod.start') —— 键是稳定英文符号，词典见 ./i18n/locales/chs.ts 与 ./i18n/locales/en.ts。
 * 2. 中文原文轨（旧）：tr('开始') —— 键就是会变的中文原文，仅用于尚未迁移的调用点。
 * 两条路径最终走同一个 resolveAny()，语言切换、自定义语言包、DOM 重译行为完全一致。
 */
import { chs, type I18nKey } from './i18n/locales/chs';
import { en } from './i18n/locales/en';
import { fr, frMeta } from './i18n/locales/fr';
import { jp, jpMeta } from './i18n/locales/jp';

export type { I18nKey };
export type Locale = 'chs' | 'en' | (string & {});

/** 语言包元信息 */
export interface LocaleMeta {
  /** 语言代码：内置为 chs（简体中文）/ en（英文），自定义包自定 */
  code: string;
  /** 语言显示名（用该语言自身书写） */
  name: string;
  /** 书写方向，默认 ltr */
  dir?: 'ltr' | 'rtl';
}

/** 语言包（v2）：meta 元信息 + 符号键译文表；缺失译文时回退 chs 原文 */
export interface LocalePack {
  version: 2;
  meta: LocaleMeta;
  /** 符号键（I18nKey）→ 译文 */
  strings: Record<string, string>;
}

/** 旧版持久化/状态里的地区码 → 现行语言码 */
const LEGACY_LOCALE_ALIASES: Record<string, string> = { 'zh-CN': 'chs', 'en-US': 'en' };

/** 把旧地区码（zh-CN / en-US）归一成现行语言码，其余原样返回 */
export function normalizeLocaleCode(code: string): string {
  return LEGACY_LOCALE_ALIASES[code] ?? code;
}

/** 内置语言代码（自定义语言不参与这二者的持久化覆盖）；jp 为全量日语包，fr 仍为用于测试菜单切换的部分语言包 */
export const BUILTIN_LOCALES = ['chs', 'en', 'fr', 'jp'] as const;

/** 旧版 v1 英文词典快照（中文原文 → 英文）：只给尚未迁完的旧翻译轨 tr() 兜底 */
const LEGACY_V1_EN: Record<string, string> = {
    // 元信息
    'ChordFlow · 顺其自然，顺其和弦。': 'ChordFlow · Go with the chord!',
    'ChordFlow · 顺其自然，顺其和弦。—— 本地离线 MIDI 和弦训练器。':
      'ChordFlow · Go with the chord! — A local offline MIDI chord trainer.',
    '顺其自然，顺其和弦。': 'Go with the chord!',
    '漂亮！你找到感觉了。顺其和弦！': 'Nice! You got the flow. Go with the chord!',
    '点任意处继续': 'Tap anywhere to carry on',

    // 顶部控制舱
    '开始': 'Start',
    '暂停': 'Pause',
    '重置': 'Reset',
    '热身 · 单和弦': 'Warm-up · Chord Challenge',
    '0~5 分钟：单和弦特训': '0–5 min: Chord Challenge drills',
    '主练 · 和弦进行': 'Main · Progressions',
    '5~20 分钟：和弦进行转换': '5–20 min: Progression transitions',
    '进阶 · 全调移调': 'Advanced · Transposition',
    '20~30 分钟：全调移调拓展': '20–30 min: All-key transposition',
    '自由弹奏': 'Free Play',
    '单和弦': 'Chord Challenge',
    '和弦进行': 'Progressions',
    '识谱练习': 'Sight Reading',
    '跟弹': 'Play Along',
    '跟弹练习': 'Play Along',
    '点击页面任意位置激活声音': 'Click anywhere to enable audio',
    '点击切换要监听的 MIDI 设备': 'Click to switch MIDI input device',
    '正在检测 MIDI 设备…': 'Detecting MIDI devices…',
    '完成一次 30 分钟计时即打卡，连胜 ≥3 天解锁R&B拓展曲库':
      'Complete a 30-minute session to check in. Reach a 3-day streak to unlock the Contemporary R&B pack.',
    '今日练习报告与明日推荐': "Today's practice report and tomorrow's recommendations",
    '移调、输出设备、报告与定制和弦进行': 'Transpose, audio output, reports and custom chord progressions',
    '更多': 'More',
    '报告': 'Report',
    'ChordFlow 配置：音色与手感 / 音频 / 键盘与八度 / 判定与辅助 / 识谱练习 / 界面与语言 / 其它':
      'Configure ChordFlow: tone / audio / keyboard / judgement / sight reading / interface / other',
    '配置': 'Configure',
    '定制和弦进行最多 32 个和弦': 'A custom chord progression can contain at most 32 chords',
    '创建并保存你自己的和弦进行': 'Create and save your own chord progressions',
    '定制和弦进行': 'Custom Chord Progressions',
    '切换日间 / 夜间主题': 'Switch light / dark theme',
    '主题': 'Theme',

    // 配置菜单
    // 分组标题（配置面板由 schema 渲染分组）
    '音色与手感': 'Tone & touch',
    '键盘与八度': 'Keyboard & octave',
    '判定与辅助': 'Judgement & aids',
    '音频': 'Audio',
    '界面与语言': 'Interface & language',
    '其它': 'Other',
    // 开关档位 / 多态控件的独立文案（状态不再拼进整句）
    '柔和': 'Soft',
    '标准': 'Linear',
    '硬朗': 'Hard',
    '严格': 'Strict',
    '宽松': 'Lenient',
    '固定': 'Pinned',
    '悬停': 'Hover',
    '音色': 'Timbre',
    '轻弹温润，重击带点金属脾气。': 'Warm when you whisper, a bit bitey when you push.',
    '亮，带铃铛味；八十年代就爱这口。': 'Bright, a little bell-y. Very eighties, and it knows it.',
    '一开口就亮，撑和弦很在行。': 'Bright entrance; great at holding a chord down.',
    '暖、软、微微发糊，铺底刚好。': 'Warm, soft, slightly hazy. Does the job underneath.',
    '干净得没脾气，练耳朵正好。': 'Pure, no fuss. Just the job for ear training.',
    '合成铜管': 'Synth Brass',
    'FM电钢': 'FM EP',
    '模拟电钢': 'Analog EP',
    '正弦波': 'Sine',
    '采样电钢': 'Sampled EP',
    '键盘键数': 'Keyboard size',
    '有几键选几键，别硬撑。': 'Pick the keys you actually have. No need to kid yourself.',
    '键': 'keys',
    '37 键': '37 keys',
    '49 键': '49 keys',
    '61 键': '61 keys',
    '88 键': '88 keys',
    '1 拍': '1 beat',
    '2 拍': '2 beats',
    '3 拍': '3 beats',
    '4 拍': '4 beats',
    '5 拍': '5 beats',
    '6 拍': '6 beats',
    '7 拍': '7 beats',
    '8 拍': '8 beats',
    '八度偏移': 'Octave shift',
    '够不着？挪个八度，不丢人。': 'Can\'t reach? Shift an octave. No shame in that.',
    '判定模式': 'Judgement',
    '严格：每个音高与键数完全一致；宽松：可换八度，但音级与键数都要对。':
      'Strict: exact pitches and key count. Lenient: octaves free, pitch classes and key count still required.',
    '判定：宽松': 'Judgement: Lenient',
    '判定：严格': 'Judgement: Strict',
    '宽松（强制）': 'Lenient (forced)',
    '力度感应': 'Velocity curve',
    '键太轻就调柔和，太重就调硬朗。拿不准？别动。':
      'Keys too light? Soft. Too heavy? Hard. Unsure? Leave it.',
    '力度感应：低': 'Velocity: Soft',
    '力度感应：中': 'Velocity: Linear',
    '力度感应：高': 'Velocity: Hard',
    '力度记号：{0}': 'Dynamics: {0}',
    '力度 {0}': 'Dynamics {0}',
    '很弱': 'very soft',
    '弱': 'soft',
    '中弱': 'medium soft',
    '中强': 'medium loud',
    '强': 'loud',
    '很强': 'very loud',
    '平稳': 'Steady',
    '渐强': 'Crescendo',
    '渐弱': 'Diminuendo',
    '起伏': 'Swell',
    '梦幻': 'Dreamy',
    '温柔': 'Tender',
    '温暖': 'Warm',
    '惆怅': 'Wistful',
    '明亮': 'Bright',
    '庄重': 'Solemn',
    '渴望': 'Yearning',
    '律动': 'Driving',
    '热烈': 'Passionate',
    '昂扬': 'Triumphant',
    '记谱力度；懒得设就让系统猜。': 'Notated dynamics; leave it blank and the app guesses.',
    '自动力度': 'Auto dynamics',
    '力度标注非法': 'Invalid dynamics',
    '力度记号非法': 'Invalid dynamic level',
    '力度轮廓非法': 'Invalid dynamic contour',
    '重音标记非法': 'Invalid accent flag',
    '鼓组音量': 'Drum volume',
    '鼓太抢戏就往下拽。': 'Drums hogging the spotlight? Turn them down.',
    '降低鼓组音量': 'Lower drum volume',
    '提高鼓组音量': 'Raise drum volume',
    '弹对后需连续按对的次数（0-8，0 = 弹对即切）': 'Holds to confirm before advancing (0-8; 0 = instant advance)',
    '减少巩固次数': 'Fewer confirm holds',
    '增加巩固次数': 'More confirm holds',
    // 音频输出设备
    '音频输出设备': 'Audio output device',
    '输出设备': 'Audio output',
    '点击切换音频输出设备（Chrome / Edge 110+ 支持）':
      'Click to switch audio output (Chrome / Edge 110+)',
    '音频输出设备（点击切换）': 'Audio output device (click to switch)',
    '点击切换音频输出设备（当前：{0}）': 'Click to switch audio output (current: {0})',
    '系统默认': 'System default',
    '输出设备 {0}': 'Output device {0}',
    '音频输出切换失败：设备不可用或浏览器不支持':
      'Audio output switch failed: device unavailable or unsupported browser',
    '已切换音频输出：{0}': 'Audio output switched: {0}',
    '指法参考': 'Fingering',
    '手指编号摆着，看不看随你。': 'Numbers on the keys. Use them or don\'t.',
    '指法：开': 'Fingering: On',
    '指法：关': 'Fingering: Off',
    // 有限音域根音兜底
    '音域兜底': 'Root adaptation',
    '已启用音域兜底': 'Root adaptation enabled',
    '根音兜底：开': 'Root adaptation: On',
    '根音兜底：关': 'Root adaptation: Off',
    '根音兜底：{0}': 'Root adaptation: {0}',
    '色彩族提示': 'Family tags',
    '色彩族提示：{0}': 'Family tag: {0}',
    '答对了说一句色彩；自由弹时嘴比较碎。嫌烦就关。':
      'Correct answer: it whispers the colour. Free play: it won\'t stop talking. Down to you.',
    '启动音乐': 'Startup jingle',
    '启动音乐：{0}': 'Startup jingle: {0}',
    '版本': 'Version',
    '界面缩放': 'UI Scale',
    '字小就放大。4K 屏别怪它跟着系统一起放大。':
      "Too small? Make it bigger. On 4K it stacks with your OS zoom — don't say I didn't warn you.",
    '字小就往上调，最高 130%。它和系统显示缩放会叠加，4K 屏上别两头一起加。':
      "Too small? Go up, 130% at most. It stacks with your OS zoom, so don't double up on a 4K screen.",
    '控制舱显示': 'Control pod',
    '控制舱：固定': 'Pod: pinned',
    '控制舱：悬停': 'Pod: hover',
    '固定：一直在。悬停：想用才露面。': 'Pinned: always there. Hover: only when you call it.',
    '悬停展开控制舱': 'Hover to reveal controls',
    '窗口较小，建议最大化以获得完整布局': 'Window is small — maximize for the full layout',
    '立即最大化': 'Maximize now',
    '关闭提醒': 'Dismiss reminder',
    '开场那小段，听腻了就关。': 'The little hello tune. Off if you\'ve heard enough.',
    '开': 'On',
    '25 键': '25 keys',
    '根音已折叠至可弹八度，和声不变': 'Root folded into playable octave — harmony unchanged',
    '和弦已整体折叠至可弹音域，和声不变': 'Chord folded into playable range — harmony unchanged',
    '根音不可弹，已用和弦内音替代低音（自动转位）':
      'Root out of reach — chord tone substituted as bass (auto inversion)',
    '根音超出可弹音域，已按省略根音判定（三度与延伸音仍需弹出）':
      'Root out of range — judged rootless (third and extensions still required)',
    '键少够不着根音？它会自己想办法。关掉就硬碰硬。':
      'Too few keys for the root? It\'ll improvise. Off means tough luck.',
    // 指法提示：短句为主，偶尔替用户的手指说两句公道话
    '单音：顺手哪根指都行。': 'Single note: whatever finger is already there.',
    '最低是黑键：2 指起手，拇指别去挤。': 'Lowest note is black: start with 2, keep the thumb off it.',
    '自然手型：4 指短，跳过它是故意的。':
      'Natural hand shape: finger 4 is short — skipping it is on purpose.',
    '跨度需要 4 指分担，其余交给 1、2、3、5。':
      'The span needs finger 4; fingers 1, 2, 3 and 5 take the rest.',
    '超过单手可按范围：分把位弹，先按下方一组，手上移再按上方一组。':
      'Beyond one hand: play the lower group first, then shift up for the upper group.',
    '换把': 'Shift position',
    '左{0} + 右{1}': 'L{0} + R{1}',
    '语言': 'Language',
    '降低八度': 'Octave down',
    '升高八度': 'Octave up',

    // 模式选项
    '训练子模式：同根音换色彩 / 同色彩扫根音（一色扫完 12 调自动换下一色）/ 换根音档内随机 / 手型变换（固定根音与色彩，扫同一和弦的多种排列）':
      'Training mode: same root / same quality / random roots / voicing scan.',
    '钉住根音 · 换色彩': 'Pin the root · Swap colours',
    '守住色彩 · 走根音': 'Hold the colour · Walk the roots',
    '换根音 · 档内随机': 'Change root · Random within tier',
    '随机出题 · 快反应': 'Random draw · Quick reply',
    '同和弦 · 换手型': 'One chord · New shapes',
    '根音（手型变换：固定根音扫排列）': 'Root (voicing scan: fixed root)',
    '根音（仅同根音模式可选；换根音模式下由切换方式控制）':
      'Root (only in same-root mode)',
    '决定训练和弦库：新手=三和弦与挂留；中等=七和弦与加音（默认）；专家=9/11/13 延伸、变化属七、四度叠置与斜杠低音':
      'Chord pool: Beginner=triads/sus; Intermediate=7ths/add (default); Expert=extensions/altered/quartal/slash.',
    '难度：新手': 'Difficulty: Beginner',
    '难度：中等': 'Difficulty: Intermediate',
    '难度：专家': 'Difficulty: Expert',
    '切换方式': 'Change method',
    '顺序切换': 'Sequential',
    '随机切换': 'Random',
    '四度圈': 'Circle of fourths',
    '隐藏键位提示，凭听觉与手型寻找和弦': 'Hide key hints; find chords by ear and shape',
    '盲听：开': 'Ear training: On',
    '盲听：关': 'Ear training: Off',

    // 色彩族与分层练习范围
    '大三': 'Major',
    '小三': 'Minor',
    '属七': 'Dominant 7th',
    '变化 / 增': 'Altered / Aug',
    '挂留 / 开放': 'Sus / Open',
    '全部和弦': 'All chords',
    '扫完 12 个根音后换品质': 'Quality changes after all 12 roots',
    '每个根音依次弹完所选色彩，再换下一个根音':
      'Play every selected colour on one root before moving to the next root',
    '每题随机换品质': 'Quality is randomized each question',
    '固定本题品质': 'Quality fixed for this question',
    '同色彩·换根音：指定严格乐理色彩族；全部表示按难度池逐个 quality 扫':
      'Same quality: pick a strict chord-colour family; All cycles each quality in the tier',
    '练习范围': 'Practice scope',
    '具体性质': 'Exact quality',
    '根音': 'Root',
    '低音': 'Bass',
    '不确定自己在弹什么？没关系，你只管弹，我来猜。':
      "Aimlessly? Wanna go with the flow? That's fine — I'll help you figure out what you're playin' right now.",
    '全部性质': 'All qualities',
    '转位：开': 'Inversions: On',
    '转位：关': 'Inversions: Off',
    '开启后练习范围包含转位；关闭时只练原位': 'Include inverted chords in scope; off = root position only',
    '范围外': 'Out of scope',
    // 单和弦两层控制台
    '训练策略': 'Training strategy',
    '和弦池': 'Chord pool',
    '推进': 'Progression',
    '选起点': 'Pick a starting root',
    '当前练习品质 · 完成一题后自动轮换': 'Current quality · auto-advances after each question',
    '系统按池序自动轮换': 'Auto-cycles through the pool',
    '完成一题后按池序自动轮换': 'Auto-cycles through the pool after each question',
    '点击设为起点': 'Click to set as starting root',
    '系统自动推进，不可手动选择': 'Auto-advanced by the system — not selectable',
    // 分层控制台：层级标签 / 策略 / 推进 / 摘要 / 悬浮提示
    '色彩族': 'Colour family',
    '全部': 'All',
    '减 / 半减': 'Diminished / Half-dim',
    '具体品质': 'Exact quality',
    '顺序': 'Sequential',
    '洗牌': 'Shuffle',
    '换根音 · 随机': 'Change root · Random',
    '钉住根音 · 换色彩 · 中等': 'Pin the root · Swap colours · Intermediate',
    '中等 · 全部': 'Intermediate · All',
    '当前 {0}/12（自动推进）': 'Now {0}/12 (auto-advance)',
    '展开训练策略与练习范围（点击收起）': 'Expand training strategy & practice scope (click to collapse)',
    '低音不动，大三、小三、属七挨个换：练同一个根音上的色彩分辨':
      'Bass stays put while major, minor and dominant take turns: hear different colours over one root',
    '一种色彩走遍十二个根音：练手型平移，也练黑键不迷路':
      'Take one colour across all twelve roots: shift shapes smoothly and stay confident on the black keys',
    '色彩随机抽、根音按顺序走：练看到就能弹的反应':
      'Colour drawn at random, roots in order: train the see-it-play-it reflex',
    '一个和弦，密集、开放、骨架、无根、转位挨个来：练伴奏里的手型切换':
      'One chord, close / open / shell / rootless / inverted voicings in turn: train the shape swaps you use in comping',
    // 自由弹奏 / 计时 / 节拍悬浮提示
    '极高自由度：系统只如实识别你当下弹的音与和弦，不设目标、不判对错。弹单个音显示音名，三音以上显示和弦名与转位':
      'Total freedom: the app simply identifies what you play — no target, no right or wrong. Single notes show the note name; three or more show the chord name and inversion.',
    '猜测你在弹奏分解和弦 {0}，要不要：':
      'Looks like you\u2019re arpeggiating {0}. Want to:',
    '点此巩固这个和弦': 'Practice this chord',
    '“猜”模式': 'Guess mode',
    '在练习环节之间递个台阶：自由弹奏时猜你在弹的分解和弦，给你一个巩固入口；单和弦里弹到停不下来，会提议去听它怎么串成一段进行。嫌它话多就关掉。':
      'Hands you a step up between practice rooms: guess the arpeggio you\u2019re playing and offer a drill, or — when you just can\u2019t stop playing one chord — suggest hearing it inside a progression. Turn it off if it gets chatty.',
    '猜你觉得 {0} 这个和弦好听？': 'Sounds like you really like {0}?',
    '点击这里': 'Tap here',
    '关闭提示': 'Dismiss hint',
    '弹奏自动计时 · 停顿会自动暂停': 'Playing starts the timer · pauses when you stop',
    '已暂停 · 弹奏即继续计时': 'Paused · play to resume',
    '本轮练习正确率 {0}%': 'Accuracy this round: {0}%',
    '100% · 完美一轮！这一轮没有错音，漂亮的手感！':
      '100% · A flawless round! Not a single wrong note — beautiful touch!',
    '试试它能和哪些和弦组成进行': 'to hear what it flows into',
    '这是包含 {0} 的一段进行：先听一遍，再跟着弹':
      'Here\u2019s a progression built around {0} \u2014 give it a listen, then play along',
    '开始计时': 'Start timer',
    '点击开始 / 暂停节拍。首次点击会同时激活声音；修改 BPM 后需重新点击播放':
      'Click to start / pause the beat. First click also enables audio; after changing BPM, press play again',
    'Neo-Soul 摇摆鼓组：Kick / 军鼓 / 闭镲数字合成，偶数拍踩镲延后 22ms 形成 8 拍摇摆律动':
      'Neo-Soul swing drums: synthesized kick / snare / hi-hat, even-beat hats delayed 22ms for an 8-beat swing groove',
    '标准四四拍鼓组：四拍底鼓稳定推进，第三拍叠加军鼓，8 拍循环带回环 fill':
      'Standard 4/4 drums: steady four-on-the-floor kick, snare on beat 3, 8-beat loop with turnaround fill',
    'Trap 律动鼓组：808 长衰减底鼓 + 密集 16/32 分踩镲 + 第 3 拍 clap，8 拍循环含切分与 32 分 roll，镲片 layback 18ms':
      'Trap groove drums: long-decay 808 kick + dense 16th/32nd hats + clap on beat 3, 8-beat loop with syncopation and 32nd rolls, hats laid back 18ms',
    // 进行模式调性筛选
    '调性：全部': 'Key: All',
    '色彩：全部': 'Colour: All',
    '大调色彩': 'Major key',
    '小调色彩': 'Minor key',
    '调性筛选：按进行的起始和弦推断主音；全部表示不过滤':
      'Key filter: tonic inferred from the first chord; All = no filter',
    '按起始和弦色彩筛选大调或小调进行；全部表示不过滤':
      'Filter progressions by first-chord major/minor colour; All = no filter',
    '演示音高偏移（八度）': 'Demo pitch shift (octaves)',
    '当前根音：': 'Current root: ',
    '每完整无卡顿循环 4 遍，BPM 自动 +2': 'After 4 clean loops, BPM rises by 2 automatically',
    '自动提速：开': 'Auto tempo: On',
    '自动提速：关': 'Auto tempo: Off',
    '节拍器：开': 'Metronome: On',
    '节拍器：关': 'Metronome: Off',
    '节拍器：待激活': 'Metronome: Not activated',
    '启动中…': 'Starting…',
    '声音未激活，请点击页面或左上角状态提示后重试': 'Audio not activated — click the page or the status pill at top-left to retry',
    '节拍播放中，点击暂停': 'Beat playing — click to pause',
    '点击暂停计时': 'Click to pause the timer',
    '点击恢复计时': 'Click to resume the timer',
    '点击开始计时': 'Click to start the timer',
    '正在激活声音并起拍…': 'Activating audio and starting…',
    '待激活：先在右侧选择节拍类型，再点 ▶ 开始': 'Not activated: pick a beat type on the right, then press ▶ to start',
    '点击开始打拍（首次点击会同时激活声音）': 'Click to start the beat (first click also enables audio)',
    '计时与节拍进行中，点击暂停': 'Timer and beat running — click to pause',
    '先选节拍类型，再点 ▶。': 'Pick a beat type, then press ▶.',
    '点 ▶ 开始，声音也会一起醒。': 'Press ▶ to start; sound wakes up with it.',
    '暂停计时与节拍': 'Pause timer and beat',
    '开始计时与节拍': 'Start timer and beat',
    '暂停节拍': 'Pause beat',
    '播放节拍': 'Play beat',
    '请先在节拍类型里选择：经典滴答 / Neo-Soul / 标准四四拍 / Trap':
      'Pick a beat type first: Classic Tick / Neo-Soul / Standard 4/4 / Trap',
    '速度已修改，节拍已暂停，点 ▶ 重新播放': 'Tempo changed — beat paused, press ▶ to resume',
    '节拍类型：关 / 经典滴答 / Neo-Soul 摇摆鼓组 / 标准四四拍鼓组 / Trap 律动鼓组。选定后点 ▶ 开始打拍':
      'Beat type: Off / Classic Tick / Neo-Soul Swing Drums / Standard 4/4 Drums / Trap Groove. Pick one, then press ▶ to start',
    '关': 'Off',
    '关：节拍器停止。先选择一种节拍类型，再点 ▶ 开始打拍': 'Off: metronome stopped. Pick a beat type, then press ▶ to start',
    '经典滴答': 'Classic Tick',
    'Neo-Soul 摇摆鼓组': 'Neo-Soul Swing Drums',
    '标准四四拍鼓组': 'Standard 4/4 Drums',
    'Trap 律动鼓组': 'Trap Groove Drums',
    '经典滴答：传统正弦节拍器，默认音色，零额外 CPU 开销':
      'Classic Tick: traditional sine metronome, default sound, zero extra CPU',
    'Neo-Soul 摇摆鼓组：Kick / 军鼓 / 闭镲数字合成，偶数拍踩镲延后 22ms 形成摇摆律动':
      'Neo-Soul Swing Drums: synthesized kick / snare / hi-hat, even-beat hats delayed 22ms for a laid-back swing',
    '标准四四拍鼓组：四拍底鼓稳定推进，第三拍叠加军鼓':
      'Standard 4/4 Drums: steady four-on-the-floor kick with snare on beat 3',
    'Trap 律动鼓组：808 长衰减底鼓 + 密集 16/32 分踩镲 + 第 3 拍 clap，镲片 layback 18ms，现代 R&B 常用律动':
      'Trap Groove Drums: long 808 kick + dense 16th/32nd hi-hats + clap on beat 3, hats laid back 18ms — a modern R&B staple',
    '点击输入 BPM': 'Click to edit BPM',
    '全局移调（半音）': 'Global transpose (semitones)',
    '移调': 'Transpose',
    '移调 {0} · 轮盘显示实际音': 'Transpose {0} · wheel shows sounding chords',

    // 主卡片
    '按稳和弦保持片刻（巩固 {0} 遍自动切换下一个）': 'Hold the chord steadily ({0} clean holds auto-advance)',
    '按稳和弦保持片刻（巩固 {0} 遍自动扫向下一手型）': 'Hold steadily ({0} clean holds scan the next voicing)',
    '盲听模式：目标键位已隐藏，请凭听觉与手型寻找和弦':
      'Ear training: target keys hidden. Find the chord by ear and shape.',
    '弹对了！连续 ': 'Correct! Streak ',
    '弹对了！连续': 'Correct! Streak',
    '留在这里': 'Stay',
    '不做选择时，连对 {0} 次将自动切换': 'Auto-advance after {0} correct answers',
    '当前和弦': 'Current chord',
    '下一和弦': 'Next chord',
    '弹对当前和弦后自动流转；开启节拍器时按拍自动推进':
      'Advances after a correct chord; metronome advances by beat',
    '实时识别': 'Live detection',
    '弹奏单个音识别音名；同时按住三个或以上的音，自动识别和弦名与转位':
      'Play one note to identify it; hold 3+ notes to identify the chord and inversion',
    '听示范音（空格）': 'Play demo (Space)',
    '▶ 演示整条进行（空格）': '▶ Play progression (Space)',
    '■ 停止演示（空格）': '■ Stop demo (Space)',
    '演示循环次数（1-64）': 'Preview loop count (1–64)',
    '节拍对齐中…': 'Aligning to the next beat…',
    '预备 {0} 拍 · 随后从第 1 小节开始': 'Count-in {0} beats · then from bar 1',
    '第 {0} 小节 · {1}/{2} 拍 · {3}/{4} 拍': 'Bar {0} · beat {1}/{2} · {3}/{4} beats',
    '等下一拍再起，和弦不停。': 'Wait for the next beat; the chords keep going.',
    '欢迎曲播放中 —— 点击任意处或按任意键跳过': 'Welcome theme playing — click or press any key to skip',
    '度数：': 'Intervals: ',
    '指型：': 'Shape: ',
    '音名：': 'Notes: ',
    '左手 ': 'LH ',
    '右手 ': 'RH ',
    '指法：': 'Fingering: ',
    '手型切换 · {0} 个键需要移动': 'Voicing shift · {0} keys to move',

    // 识谱练习模式
    '训练模式小节重复': 'Measure repeat',
    '整节零错误弹完 N 遍才切换到下一小节；中途弹错则本节从头重来，切换保持锁定。0 = 关闭，弹对即前进。':
      'Advance only after N error-free passes of the whole measure. Any mistake restarts the measure and keeps advance locked. 0 = off, advance on first pass.',
    '小节重复·容错': 'Measure repeat · forgiving',
    '默认关闭。开启后弹错不再整节重来：把弹错的那个音重新弹对，就能一个音一个音继续往下走，直到下一小节。重复遍数照常计算。':
      'Off by default. With this on, a mistake no longer restarts the measure: replay just that note correctly and keep going note by note to the next measure. Repeat count still applies.',
    '关闭': 'Off',
    '零错误 {0} 遍': '{0} clean passes',
    '小节重复：整节零错误弹完 {0} 遍才切换；中途弹错从本节开头重来':
      'Measure repeat: {0} error-free passes to unlock. Any mistake restarts the measure from the top.',
    '小节重复·容错：弹错只需把该音弹对即可继续，零错误弹完 {0} 遍才切换':
      'Measure repeat · forgiving: replay the wrong note to continue; {0} error-free passes to unlock',
    '弹错了：把亮起的音符弹对就能继续往下走':
      'Wrong note — play the highlighted one correctly to keep going',
    '本小节出现错误，整节从头重来；零错误弹完才能切换':
      'Mistake in this measure — restart from the top; advance unlocks only after an error-free pass',
    '第 {0}/{1} 遍零错误完成，再来一遍即可解锁下一小节':
      'Pass {0}/{1} clean — one more to unlock the next measure',
    '第 {0}/{1} 遍完成，再来一遍即可解锁下一小节':
      'Pass {0}/{1} done — one more to unlock the next measure',
    '整节零错误达标，已解锁下一小节': 'Measure clean — next measure unlocked',
    '整节练完，已解锁下一小节': 'Measure done — next measure unlocked',
    '整首零错误完成！可重置重练或换一首': 'Whole score, zero errors! Reset to practice again or pick another',
    '整首练完！可重置重练或换一首': 'Whole score done! Reset to practice again or pick another',
    '本节还没练够遍数，切换已锁定': 'Advance locked until this measure is practised enough',
    '本节尚未零错误达标，切换已锁定': 'Advance locked until this measure is clean',
    '本节重来': 'Restarting measure',
    '本节 {0}/{1} 遍': 'Measure {0}/{1}',
    '{0} / {1} · {2}': '{0} / {1} · {2}',
    '看谱弹琴：按下亮起的音符会显示确认光带，弹对自动前进':
      'Read and play: pressing the highlighted note shows a confirmation bar; correct notes advance automatically',
    '音高不对，按亮起的音符重弹': 'Wrong pitch — play the highlighted note again',
    '整首完成！可重置重练或换一首': 'Score complete! Reset to practice again or pick another',
    '整首完成！音高与时值都对了，可重置重练或换一首': 'Score complete! Pitch and timing all correct — reset or pick another',
    '节奏读谱': 'Rhythm reading',
    '节奏读谱：关': 'Rhythm reading: Off',
    '节奏读谱：开': 'Rhythm reading: On',
    '节奏读谱：按谱面时值按住琴键，弹对音高后松开判定长短':
      'Rhythm reading: hold each key for its notated duration; release to check the timing',
    '节奏读谱开启后，用顶栏 ▶ 启动节拍器跟拍；BPM 决定音符时长':
      'With rhythm reading on, start the metronome (▶) to keep time; BPM sets note duration',
    '青色太急，绿色刚好，红色拖沓。': 'Cyan: too quick. Green: just right. Red: you\'re dragging.',
    '按住 {0} 的时长': 'Hold for {0}',
    '可以松开': 'Release now',
    '太长了，请松开后重弹': 'Too long — release and try again',
    '太长了，请立即松手并从当前音符重弹':
      'Too long — release now, then replay from this note',
    '整首已完成，没有可示范的音符': 'Score complete — no note to demo',
    '示范：{0}': 'Demo: {0}',
    '时值{0}：按住约 {1} 毫秒，目标 {2} 毫秒（{3}），再试一次':
      'Timing {0}: held ~{1} ms, target {2} ms ({3}) — try again',
    '太短': 'too short',
    '太长': 'too long',
    '已导入：{0}': 'Imported: {0}',
    '已导入：{0} · 节奏读谱已开启：按住琴键看状态条填满再松手':
      'Imported: {0} · Rhythm reading is ON: hold the key until the status bar fills, then release',
    '导入失败：{0}': 'Import failed: {0}',
    '未知错误': 'Unknown error',
    '导入曲谱（xml / musicxml）': 'Import score (xml / musicxml)',
    '导入曲谱（xml）': 'Import score (xml)',
    '导入 MIDI': 'Import...',
    '未导入文件': 'No file imported',
    '全部轨道（合并）': 'All tracks (merged)',
    '已选 {0} 条轨道': '{0} tracks selected',
    '至少选择两条轨道': 'Select at least two tracks',
    '未知歌手': 'Unknown artist',
    '建议BPM': 'Suggested BPM',
    '{0}-{1}-{2}：{3}': '{0} - {1} - {2}: {3}',
    '选择要跟弹的轨道（自选至少两条）': 'Choose tracks to follow (at least two)',
    '示例1': 'example1',
    '示例2': 'example2',
    // MIDI 跟弹视图
    'MIDI 跟弹': 'Play Along',
    '未导入': 'No file',
    '导入 MIDI（.mid / .midi），仅在本机读取': 'Import MIDI (.mid / .midi), read locally only',
    '示例片段': 'Demo excerpt',
    '载入原创示例曲《冬日絮语》片段':
      'Load an excerpt of the original demo “Whispering from December”',
    '冬日絮语（原创示例）.mid': 'Whispering from December (original demo).mid',
    '冬日絮语 · 原创示例片段': 'Whispering from December · Original demo excerpt',
    '示例加载失败：{0}': 'Demo load failed: {0}',
    '示例加载失败': 'Demo failed to load',
    '先导入一个包含音符的 MIDI 文件': 'Import a MIDI file with notes first',
    '音频引擎启动失败，请再点一次播放': 'The audio engine did not start — press play once more',
    'MIDI 解析失败': 'Could not read this MIDI file',
    'MIDI 端口打不开：{0}，请拔插一次或换一个端口':
      'Cannot open MIDI port {0} — replug the device or pick another port',
    '{0} 音': '{0} notes',
    // MIDI / MusicXML 解析报错：这些会原样进「导入失败」的提示里
    'MIDI 数据不完整': 'Incomplete MIDI data',
    'MIDI 变长整数过长': 'Malformed MIDI variable-length value',
    '不是有效的 MIDI 文件（缺少 MThd）': 'Not a valid MIDI file (missing MThd header)',
    'MIDI 头长度异常': 'Unexpected MIDI header length',
    '暂不支持 MIDI format 2': 'MIDI format 2 is not supported yet',
    '暂不支持 SMPTE 时间制式': 'SMPTE time division is not supported yet',
    'MIDI 时间分辨率异常': 'Unexpected MIDI time division',
    'MIDI 轨道长度异常': 'Unexpected MIDI track length',
    'MIDI 没有可读取的轨道': 'This MIDI file has no readable tracks',
    'MIDI 没有可弹奏的音符': 'This MIDI file has no playable notes',
    '未命名 MIDI': 'Untitled MIDI',
    '轨道 {0}': 'Track {0}',
    'XML 格式错误': 'Malformed XML',
    '不是有效的 MusicXML（缺少 score-partwise）':
      'Not a valid MusicXML file (missing score-partwise)',
    '谱例为空': 'The score is empty',
    '谱例没有可弹奏的音符': 'The score has no playable notes',
    '导入的谱例': 'Imported score',
    '所选区间内没有可识别的和弦': 'No recognizable chords in the selected range',
    '减少': 'Decrease',
    '增加': 'Increase',
    // 时值名（识谱反馈里拼进「时值{0}：按住约…」）
    '全音符': 'whole note',
    '二分音符': 'half note',
    '四分音符': 'quarter note',
    '十六分音符': 'sixteenth note',
    // 内置进行的说明里带中文转位/借用注记，英文界面原样露出来
    'IVmaj9 - V7#9/vi - vi11 - im9（同主小调借用） - V7b9（同主小调属） - im9（同主小调终止）':
      'IVmaj9 - V7#9/vi - vi11 - im9 (borrowed from parallel minor) - V7b9 (parallel-minor dominant) - im9 (parallel-minor cadence)',
    'IVmaj9 - V4/2（第三转位） - iii7 - V7alt/ii - ii9 - V13 - Imaj9':
      'IVmaj9 - V4/2 (third inversion) - iii7 - V7alt/ii - ii9 - V13 - Imaj9',
    'vi9 - V6/5（第一转位） - Imaj9 - V7#9/vi - V7alt/ii - ii9 - V13 - Imaj9':
      'vi9 - V6/5 (first inversion) - Imaj9 - V7#9/vi - V7alt/ii - ii9 - V13 - Imaj9',
    '自动识别': 'Auto',
    '自定义': 'Custom',
    '左右手分配：自动按当前和弦的音区判断，或手动指定分界音':
      'Hand split: detect it from the current chord, or set the split note yourself',
    '播放速度上限受 160 BPM 限制': 'Speed is capped at 160 BPM',
    '播放速度': 'Playback speed',
    '左右手分界音': 'Hand split note',
    'C3 分界': 'Split at C3',
    'C4 分界': 'Split at C4',
    'C5 分界': 'Split at C5',
    '循环': 'A/B loop',
    '循环起点拍': 'Loop start beat',
    '循环终点拍': 'Loop end beat',
    '循环起止小节（第 1 小节起算）': 'Loop start and end bars (counting from bar 1)',
    'A小节': 'A bar',
    'B小节': 'B bar',
    '循环起点小节': 'Loop start bar',
    '循环终点小节': 'Loop end bar',
    '预备': 'Count-in',
    '0 小节': '0 bars',
    '1 小节': '1 bar',
    '2 小节': '2 bars',
    '速度': 'Speed',
    '勾选后跟随软件节拍器 BPM，速度滑块锁定；不勾选则按 MIDI 原速 × 速度播放':
      'Follow the app metronome BPM and lock the speed slider; otherwise use the MIDI tempo × speed',
    '打开后跟随软件节拍器 BPM，速度滑块锁定；关闭则按 MIDI 原速 × 速度播放':
      'Follow the app metronome BPM and lock the speed slider; off means MIDI tempo × speed',
    '跟随节拍器': 'Follow metronome',
    '播放': 'Play',
    '停止': 'Stop',
    // 跟弹控制区：传输键（▶/⏸ 二合一 + ⏹）与分组
    '继续': 'Resume',
    '待播放': 'Ready',
    '播放中': 'Playing',
    '已暂停': 'Paused',
    '播放（空格）': 'Play (Space)',
    '从暂停处继续（空格）': 'Resume from here (Space)',
    '暂停，保留当前位置（空格）': 'Pause and keep the position (Space)',
    '暂停并停在这一拍；琴键目标与判定继续可用（空格）':
      'Pause on this beat — key targets and judging stay live (Space)',
    '停止并回到 A 小节': 'Stop and rewind to bar A',
    '播放控制': 'Playback controls',
    '音源': 'Source',
    '循环练习': 'A/B loop practice',
    'A–B 循环': 'A/B loop',
    '锁定': 'Locked',
    '开启': 'On',
    '跟节拍器': 'Metronome',
    '左右手': 'Hands',
    '左右手分配': 'Hand split',
    '示例': 'Demo',
    '播放速度：MIDI 原速 × 百分比，上限受 160 BPM 限制':
      'Playback speed: MIDI tempo × percentage, capped at 160 BPM',
    '开启后只在 A–B 小节之间重复，适合抠一段难句':
      'Repeat only between bars A–B, handy for drilling one tricky phrase',
    '打开后只在 A–B 小节之间重复，适合抠一段难句':
      'Repeat only between bars A–B, handy for drilling one tricky phrase',
    '起播前的预备拍，给你时间把手放上琴键':
      'Count-in before playback so you have time to put your hands on the keys',

    // 新手引导：Duolingo 文风，简短、活泼、鼓励式
    '欢迎来到 ChordFlow': "Welcome to ChordFlow! Let's make some music.",
    '第 {0} 步 / 共 {1} 步': 'Step {0} of {1}',
    '跳过引导': 'Skip tour',
    '上一步': 'Back',
    '下一步': 'Continue',
    '完成，开始练习！': "Done — let's play!",
    '重新观看': 'Replay tour',

    '先叫醒声音': 'First, wake up the sound',
    '浏览器要你亲自点一下才肯出声。点页面任意位置，欢迎曲就会响起——不喜欢？配置里能关掉它。':
      'Browsers need a little nudge before they make noise. Tap anywhere to wake the welcome tune — not your vibe? You can switch it off in Settings.',
    '点击任意位置或「下一步」，音乐就会开始。': 'Tap anywhere, or hit Continue — and the music begins.',

    '找到你的琴，和你的入口': 'Meet your keys — and the control pod',
    '插上 MIDI 键盘会自动认出来，右上角能看到它的名字。有多台设备？点那个状态胶囊就能切换。没键盘？切到英文输入法，用电脑键盘 <em>A W S E D F T G Y H U J K O L P ;</em> 也能弹。<br/>顶部那条细线藏着所有按钮——鼠标悬停就展开；点 <em>配置</em> 进去，音色、键数、八度、判定松紧、力度、指法、界面缩放都能调。':
      'Plug in a MIDI keyboard and we\'ll spot it automatically — its name shows up top right. Got several? Tap that status pill to switch. No keyboard? The letters <em>A W S E D F T G Y H U J K O L P ;</em> work too.<br/>That thin line up top hides all the buttons — hover to reveal them. Tap <em>Settings</em> to tune timbre, key count, octave, judgement, velocity, fingering and UI scale.',
    '你的琴，就是入口。': 'Your keyboard is the door.',
    'MIDI 状态': 'MIDI status',

    '五种玩法，随你挑': 'Five modes — pick your playground',
    '<em>自由弹奏</em>：随手弹，看轨迹。<br/><em>单和弦</em>：练听感与手型。<br/><em>和弦进行</em>：让和弦流动起来。<br/><em>识谱练习</em>：照着五线谱弹单音。<br/><em>跟弹练习</em>：导入自己的 MIDI，挑轨道、自动分手、循环跟弹。<br/>没有规定路线——哪个好玩就先点哪个，想怎么逛就怎么逛。':
      '<em>Free Play</em>: noodle and watch the trails.<br/><em>Chord Challenge</em>: train your ears and hands.<br/><em>Progression</em>: make chords flow.<br/><em>Sight Reading</em>: play single notes from staff notation.<br/><em>Follow Along</em>: bring in your own MIDI, pick a track, split hands, loop the hard bars.<br/>No set route — tap whatever looks fun and wander around. Your curiosity leads the way!',
    '好奇心就是最好的路线图。': 'Curiosity is the best map.',

    '判定有脾气，但很讲理': 'The judge is strict — but fair',
    '和弦要<em>稳稳地按住</em>，等它亮起来回应你——手感到了，自然会往下走。进行模式偶尔卡壳也别慌，弹顺了照样放行。<br/>左右手用不同颜色，键上有手指编号；按 <em>空格</em> 随时试听。要是连续打结，会陪你做一段分解练习，跟着光圈走一遍就松开。':
      'Hold the chord <em>steady</em> and wait for it to glow back at you — when it feels right, you\'ll glide to the next one. A stumble in Progression mode? No sweat — find your groove and you\'re back in.<br/>Left and right hands wear different colours, and the keys show finger numbers. Hit <em>Space</em> to listen anytime. If you keep tying yourself in knots, we\'ll slow things down together — follow the glow once and you\'re free.',
    '慢慢来，弹对就是赚到。': 'Slow and steady. Every hit counts.',

    '想读谱？我们有真谱面': 'Ready to read notes? We\'ve got real sheet music',
    '「识谱练习」是真正的五线谱：固定谱面、逐音判定，内置示例1和示例2（欢乐颂），也能导入曲谱（xml）。<br/>状态条会告诉你长短：<span class="c-short">青色</span>太短、<span class="c-good">绿色</span>正好、<span class="c-long">红色</span>太久。当前音符始终在画面中央，跑不掉。':
      'Sight Reading is the real deal: fixed notation, note-by-note feedback, two built-in tunes (including Ode to Joy), plus XML import.<br/>The bar tells you timing: <span class="c-short">muted teal</span> is too short, <span class="c-good">green</span> is just right, <span class="c-long">red</span> is too long. The current note stays centred, so it never runs off.',
    '读谱这件事，从这一音符开始。': 'Reading music starts with one note.',

    '玩法地图，随时翻': 'The whole playbook, one tap away',
    '五种玩法怎么玩、每个按钮什么脾气、MIDI 怎么导入，都写在这份说明里。<br/><a class="onboarding-docs-link" href="docs.html" target="_blank" rel="noopener">打开完整玩法说明 →</a>':
      'How all five modes work, what each button is thinking, and how to bring in your own MIDI — it\'s all in here.<br/><a class="onboarding-docs-link" href="docs.html" target="_blank" rel="noopener">Open the full playbook →</a>',
    '先逛一圈，再动手。': 'Take a look around, then jump in.',

    '新手引导': 'Newcomer tour',
    '再看一遍，没人拦你。': 'Watch it again. Nobody\'s stopping you.',
    '下一音': 'Next note',

    // 训练反馈
    '松开琴键继续': 'Release keys to continue',
    '下一手型': 'next voicing',
    '巩固 {0} 次自动扫向同一和弦的下一手型': 'Auto-scan next voicing after {0} holds',
    '{0} 次': '{0}×',
    '弹对即切': 'instant advance',
    '连对 {0} 次自动切换': '{0} holds to advance',
    '弹错重练：连续按对 {0}/{1} 次后自动切换下一个和弦':
      'Retry: {0}/{1} correct in a row to advance',
    '已弹对 · 即将切换到下一和弦；灰蓝虚线是下一和弦，弹实线框的当前和弦':
      'Correct · advancing soon; grey-blue dashed keys are the next chord — play the solid-lit chord now',
    '已弹对 · 松开琴键，切到下一个和弦；灰蓝虚线是下一和弦，弹实线框的当前和弦':
      'Correct · release the keys to advance; grey-blue dashed keys are the next chord — play the solid-lit chord now',
    '已弹对 · 下一拍切换到下一和弦；灰蓝虚线是下一和弦，弹实线框的当前和弦':
      'Correct · next chord on the next beat; grey-blue dashed keys are the next chord — play the solid-lit chord now',
    '灰蓝虚线是下一和弦预告，现在弹实线框的当前和弦':
      'Grey-blue dashed keys preview the next chord — play the solid-lit chord now',
    '想跟拍练？点顶部播放键开启节拍器；也可以先按自己的节奏弹':
      'Want to lock in with a beat? Hit play up top to start the metronome — or keep your own tempo for now.',
    '意犹未尽：已巩固 {0} 遍，松开后切换': 'One more time: {0} solid holds — release to advance',
    '分解练习：请从低到高依次弹出 {0}{1} · 正确 {2}/3 遍后解除惩罚':
      'Arpeggio drill: play {0} low to high {1} · {2}/3 clean passes to clear',
    '分解练习：请从低到高依次弹出': 'Arpeggio drill: play low to high',
    '正确 {0}/3 遍后解除惩罚': '{0}/3 clean passes to clear',
    '正确': 'Clean passes',
    '/3 遍后解除惩罚': '/3 to clear penalty',
    '/{0} 遍后解除惩罚': '/{0} to clear penalty',
    '超时了：先弹一遍分解和弦再继续': 'Time up — play the arpeggio once, then carry on',
    '（当前第 {0}/{1} 个音）': ' ({0}/{1})',
    '分解练习完成，恢复正常练习！': 'Arpeggio drill complete — back to normal!',
    '这一轮完成啦！可以切到更难的模式，或去自由练习随便逛逛。':
      'One round down! Try a harder mode, or wander into Free Play.',
    '这一轮指型走完啦！可以升级和弦池，或切到自由练习随心弹。':
      "You've worked through this shape! Unlock a harder chord pool, or jam freely in Free Play.",
    '进入惩罚模式': 'PENALTY TRIGGERED',

    // 编辑器与分享
    '定制和弦进行编辑器': 'Custom Chord Progression Editor',
    '当前和弦拍号': 'Chord meter',
    '当前和弦持续拍数（按拍号分母计）': 'Chord duration in beats',
    '当前和弦节奏型': 'Chord rhythm',
    '添加和弦': 'Add chord',
    '输入进行名称，如：我的深夜漫步': 'Name your progression, e.g. Midnight Walk',
    '整段试听': 'Preview all',
    '保存进行': 'Save progression',
    '拍': 'beats',
    '长音铺底': 'Sustain',
    '短促切分': 'Short',
    '附点推动': 'Dotted',
    '切分律动': 'Syncopated',
    '四分琶音': 'Quarter-note arpeggio',
    '八分琶音': '8th arpeggio',
    '十六分琶音': '16th arpeggio',
    '拍号': 'Meter',
    '持续拍数': 'Beats',
    '节奏型': 'Rhythm',
    '上移': 'Move up',
    '下移': 'Move down',
    '试听': 'Preview',
    '删除': 'Delete',
    '尚未添加和弦，选择根音与性质后点击"添加和弦"':
      'No chords yet — pick a root and quality, then click "Add chord"',
    '我的定制和弦进行': 'My Custom Progression',
    '下载全部自建和弦进行为 JSON 文件，并复制分享码': 'Download custom chord progressions as JSON and copy share code',
    '导出和弦进行': 'Export',
    '导出全部': 'Export all',
    '我的进行': 'My progressions',
    '逐条导出、删除已保存的自建进行': 'Export or delete saved progressions one by one',
    '还没有自建进行，保存一条后可在这里逐条导出或删除': 'No custom progressions yet — save one to export or delete it here',
    '导出 JSON 和分享码。': 'Export JSON and a share code.',
    '删掉它。要点两次，防手滑。': 'Delete it. Twice, actually — no accidental deletions.',
    '导出': 'Export',
    '确认删除？': 'Confirm delete?',
    '已导出「{0}」并复制分享码': 'Exported "{0}" and copied the share code',
    '已导出「{0}」JSON 文件': 'Exported "{0}" as JSON',
    '已删除自建进行「{0}」': 'Deleted custom progression "{0}"',
    // MIDI A–B 段转成进行
    '转成进行': 'Turn into progression',
    '把当前 A–B 区间转成定制和弦进行（会打开编辑器）':
      'Turn the current A–B range into a custom chord progression (opens the editor)',
    '已转成 {0} 个和弦，在弹窗里改名字并点「保存进行」即可':
      'Converted into {0} chords — rename it in the popup and click "Save progression"',
    '没识别出和弦，换个区间或只勾选和弦轨再试':
      'No chords detected — try a different range, or select just the chord track',
    'A–B 区间太短，先把循环起点和终点拉开一些':
      'The A–B range is too short — move the start and end further apart',
    'A–B 区间超过 {0} 小节，缩短后再转':
      'The A–B range exceeds {0} bars — shorten it before converting',
    '粘贴 JSON 文件内容或分享码导入': 'Import pasted JSON or share code',
    '导入和弦进行': 'Import',
    '粘贴分享码（ChoFlo: 开头）或 JSON 文件内容…': 'Paste a ChoFlo share code or JSON content…',
    '确认导入': 'Confirm import',

    // 报告
    '今日练习报告': "Today's Practice Report",
    '分钟': 'min',
    '弹对': 'Correct',
    '弹错': 'Wrong',
    '连胜天数': 'Streak days',
    '本周打卡': 'This week',
    '今日掌握度': "Today's mastery",
    '薄弱环节（遗忘曲线提示）': 'Weak spots (forgetting curve)',
    '明日推荐练习': "Tomorrow's practice",
    '掌握度 {0}%（{1} 次）{2}': 'Mastery {0}% ({1} tries){2}',
    '· 今日已练': ' · practised today',
    '暂无练习数据——先弹几组和弦吧': 'No practice data yet — play a few chords first',
    '暂无薄弱环节': 'No weak spots yet',
    '当前掌握度良好，保持节奏 🎯': 'Mastery looks good — keep the groove 🎯',

    // 提示与状态
    '旧版本本地数据已自动升级，原有设置与定制和弦进行已保留':
      'Legacy local data was upgraded automatically. Your settings and custom chord progressions are preserved.',
    '{0} 加载中…': 'Loading {0}…',
    '{0} 已就绪': '{0} ready',
    '音色加载失败，请刷新页面': 'Timbre failed to load — refresh the page',
    '点击任意处激活声音': 'Click anywhere to enable sound',
    '点一下就有声；没声就再点一下。': 'Click once for sound. Nothing? Give it another click.',
    '当前浏览器不支持 Web MIDI，请使用 Chrome 或 Edge':
      'Web MIDI is unavailable — use Chrome or Edge',
    '台设备': 'devices',
    '{0} 台设备': '{0} devices',
    '已连接': 'connected',
    '{0} 已连接': '{0} connected',
    '（{0} 键）': ' ({0} keys)',
    // 状态胶囊短标签（完整引导收纳在悬浮气泡里）
    '待激活': 'Not activated',
    '开启声音 →': 'Enable sound →',
    '声音已开启': 'Sound on',
    '正在加载…': 'Loading…',
    '重试开启 →': 'Retry →',
    '先听一遍再弹：空格试听，按稳和弦保持片刻': 'Listen first, then play: Space to preview, hold the chord steady',
    '没有 MIDI 键盘？切到英文输入法，用电脑键盘 A W S E D F T G Y H U J K O L P ; 也能练': 'Unluckily no MIDI keyboard around? Try using just your keyboard — though it\'s barely usable.',
    '试听开场音乐': 'Play intro music',
    '已完成固定 C 的四种基础色彩，下一轮迁移到 G 与 F；想扩大范围可在配置里升级和弦池': 'Completed the four basic colours on C. Next: G and F. Expand the chord pool in settings if you like',
    '第 {0} 关': 'Stage {0}',
    '四种基础色彩': 'Four basic colours',
    '固定 C：大、小、挂留、回到大': 'Fixed C: major, minor, sus4, back to major',
    '十二调漫游': 'Twelve-key tour',
    '守住色彩 · 走根音，扫完 12 个调': 'Hold the colour · walk the roots, all 12 keys',
    '手型与听觉': 'Voicings & ear',
    '手型变换 + 盲听，脱离键位看谱': 'Voicing scan + blind ear, beyond the keys',
    '进行与节奏': 'Progressions & rhythm',
    '进行模式加节拍，连续 3 遍干净循环': 'Progressions with beat, 3 clean cycles',
    '当代 R&B 究极包': 'Contemporary R&B Pack',
    '完成打卡，连胜 3 天解锁 10 套隐藏进行': 'Check in for 3 days to unlock 10 hidden progressions',
    '下一关还差：': 'Next stage needs: ',
    '掌握度已达标，继续保持 🎯': 'Mastery reached — keep it up 🎯',
    '加载中': 'Loading',
    '已就绪': 'Ready',
    '音色异常': 'Audio error',
    'MIDI 已连接': 'MIDI on',
    '未连 MIDI': 'No MIDI',
    '无 Web MIDI': 'No Web MIDI',
    '已锁定': 'Locked',
    '正在加载音色，请稍候': 'Loading the timbre — please wait',
    '音名与指法（1 拇指 ~ 5 小指）': 'Notes & fingering (1 thumb – 5 pinky)',
    '已按 {0} 键视图适配 {1} 键设备，低音区部分目标可能需要用八度偏移辅助':
      'Adapted a {1}-key device to the {0}-key view; use octave shift for low targets',
    '已按 {0} 键视图适配 {1} 键设备': 'Adapted a {1}-key device to the {0}-key view',
    '未检测到 MIDI 设备（已启用键盘映射）': 'No MIDI device found (computer keyboard enabled)',
    '未检测到 MIDI 输入设备——连接后此处会列出':
      'No MIDI input detected — connected devices will appear here',
    '未连接': 'Not connected',
    '监听设备（点击切换）': 'Monitored device (click to switch)',
    '自动（活跃优先）': 'Auto (active first)',
    '自动选择最近弹奏的设备': 'Auto-select the device you play',
    '自动监听（{0} 台设备）': 'Auto ({0} devices)',
    '全部设备': 'All devices',
    '首次发声需要激活声音：请点击页面任意位置（浏览器安全限制，MIDI 按键不计入激活手势）':
      'Audio needs a user gesture: click anywhere (browser policy; MIDI notes do not count)',
    '推荐 BPM：{0}，目前已按推荐 BPM 播放': 'Now will play at recommended BPM {0}',
    '推荐 BPM：{0}，目前未按推荐 BPM 播放': "Now won't play at recommended BPM {0}",
    '🎉 连胜达成！已解锁「当代 R&B 究极包」——10 套专家级和弦进行已加入（✦ 标记）':
      '🎉 Streak unlocked the Contemporary R&B Pack — 10 expert chord progressions added (✦)',
    '还没有自建进行——先用编辑器保存一条吧': 'No custom progressions yet — save one in the editor',
    '已下载 JSON 并复制分享码（{0} 套，直接粘贴给朋友）':
      'JSON downloaded and share code copied ({0} progressions)',
    '已下载 JSON 文件（{0} 套）': 'JSON downloaded ({0} progressions)',
    '请先粘贴分享码或 JSON 内容': 'Paste a share code or JSON first',
    '导入 {0} 套': 'Imported {0}',
    '跳过 {0} 套（{1}: {2}{3}）': 'Skipped {0} ({1}: {2}{3})',
    ' 等': ' etc.',
    '没有可导入的内容': 'Nothing to import',
    '解析失败：{0}': 'Parse failed: {0}',
    '格式不正确': 'Invalid format',
    '✦ 当代 R&B 究极包（已解锁）': '✦ Contemporary R&B Pack (unlocked)',
    '🔒 当代 R&B 究极包（连胜 3 天解锁）': '🔒 Contemporary R&B Pack (3-day streak)',
    '完成 30 分钟计时打卡，连胜 3 天即可解锁 10 套专家级和弦进行':
      'Complete a 30-minute check-in for 3 days to unlock 10 expert chord progressions',

    // 音名 / 音程 / 手型等音乐术语
    '当前根音：{0}': 'Current root: {0}',
    '当前根音：C3': 'Current root: C3',
    '纯一度': 'Unison',
    '小二度': 'Minor 2nd',
    '大二度': 'Major 2nd',
    '小三度': 'Minor 3rd',
    '大三度': 'Major 3rd',
    '纯四度': 'Perfect 4th',
    '三全音': 'Tritone',
    '纯五度': 'Perfect 5th',
    '小六度': 'Minor 6th',
    '大六度': 'Major 6th',
    '小七度': 'Minor 7th',
    '大七度': 'Major 7th',
    '{0} 度': '{0} interval',
    '单音 · {0} 音级': 'Single note · {0} pitch class',
    '{0} · {1} 为根音': '{0} · {1} is the root',
    '{0} · {1} · 根音 {2}': '{0} · {1} · root {2}',
    '大三和弦': 'Major triad',
    '小三和弦': 'Minor triad',
    '挂二和弦': 'Sus2 chord',
    '挂四和弦': 'Sus4 chord',
    '减三和弦': 'Diminished triad',
    '增三和弦': 'Augmented triad',
    '未匹配常用和弦 · {0} 音级': 'No common chord matched · {0} pitch classes',
    'MIDI 设备': 'MIDI device',
    '密集': 'Close',
    '开放': 'Drop-2',
    '骨架': 'Shell',
    '无根': 'Rootless',
    '转位': 'Inversion',
    '新手': 'Beginner',
    '中等': 'Intermediate',
    '专家': 'Expert',
    '不做选择时，连对 3 次将自动切换': 'Auto-advance after 3 correct answers',

    // 分享码导入校验
    '旧版分享码已停用，请让分享者用新版重新导出':
      'Legacy share codes are retired — ask the sender to re-export with the new version',
    '分享码数据损坏或版本不兼容': 'Share code is corrupted or from an incompatible version',
    '和弦条目缺失': 'Chord entry missing',
    'symbol 非法': 'Invalid symbol',
    'roman 非法': 'Invalid roman',
    '根音 {0} 不在白名单': 'Root {0} is not allowed',
    '性质 {0} 不在白名单': 'Quality {0} is not allowed',
    '拍号非法': 'Invalid meter',
    '节奏型非法': 'Invalid rhythm',
    'beats 仅支持 1-64 拍': 'beats must be between 1 and 64',
    '低音 {0} 不在白名单': 'Bass {0} is not allowed',
    '(整个文件)': '(whole file)',
    '分享码版本不匹配（需要 v2）': 'Share code version mismatch (v2 required)',
    '缺少 progressions 数组': 'Missing progressions array',
    '(未命名)': '(unnamed)',
    '条目缺失': 'Entry missing',
    '和弦数量 {0} 不在 2~{1}': 'Chord count {0} is out of range (2-{1})',

    // 自定义语言包导入导出
    '导入': 'Import',
    '导入语言包': 'Import pack',
    '导出模板': 'Export template',
    '导入你的语言包（JSON）。': 'Import your language pack (JSON).',
    '导出语言模板；留空的就是待译。': 'Export the template; blanks are yours to fill.',
    '语言包已导入：{0}': 'Language pack imported: {0}',
    '语言包导入失败：{0}': 'Language pack import failed: {0}',
    '语言包模板已导出': 'Language pack template exported',

    // 分类标签
    'R&B / Neo-Soul': 'R&B / Neo-Soul',
    '经典爵士与灵魂乐': 'Classic Jazz & Soul',
    '现代流行 Pop': 'Modern Pop',
    '古典和声进行': 'Classical Harmony',
    '复杂华丽 J-Pop': 'Elaborate J-Pop',
    '✦ 当代 R&B 究极包': '✦ Contemporary R&B Pack',
    '我的自定义': 'My Custom',

    // 内置和弦进行 · R&B / Neo-Soul：进行名称
    '经典四度顺滑下行': 'Classic Smooth Fourth Descent',
    '属七升九张力解决': 'Dominant 7♯9 Tension Resolution',
    '慵懒小调循环': 'Lazy Minor Loop',
    '替代属和弦半音阶': 'Chromatic Secondary Dominant',
    '悬浮十一和弦律动': 'Suspended 11th Groove',
    '深夜电钢漫步': 'Late-Night Electric Piano Walk',
    '暗调布鲁斯转折': 'Dark Blues Turnaround',
    '摩城阶梯上行': 'Motown Stepwise Ascent',
    '借用降六级大九': 'Borrowed ♭VI Major 9',
    '福音半音减七桥接': 'Gospel Chromatic Diminished Bridge',
    '双小九平行漂移': 'Parallel Double Minor 9 Drift',
    '现代卧室灵魂律动': 'Modern Bedroom Soul Groove',
    '降三级色彩惊喜': '♭III Colour Surprise',
    '粘稠小十一摇摆': 'Syrupy Minor 11 Swing',
    '属十三级联回转': 'Dominant 13 Cascade Turnaround',
    '阳光福音四一进行': 'Sunny Gospel IV–I',
    '暗黑新灵魂乐循环': 'Dark Neo-Soul Loop',
    '悬置属和弦微光': 'Suspended Dominant Glow',
    '午夜慢板小调对话': 'Midnight Slow Minor Dialogue',
    '华丽七九收束进行': 'Elaborate 7th/9th Cadence',
    '心跳妄想循环': 'Heartbeat Daydream Loop',
    '霓虹夜色独白': 'Neon Night Monologue',
    '新世代明亮脉冲': 'New-Gen Bright Pulse',
    '悬浮心跳切分': 'Suspended Heartbeat Syncopation',
    '低音滑行夜地铁': 'Sliding Bass Night Ride',
    '半音下沉告别曲': 'Chromatic Sinking Farewell',

    // 内置和弦进行 · 经典爵士 / 流行 / 古典：进行名称
    '黄金二五一进行': 'Golden ii–V–I',
    '一六二五标准循环': 'Standard I–VI–ii–V',
    '小调二五一解决': 'Minor ii–V–i Resolution',
    '三六二五进阶进行': 'Advanced iii–VI–ii–V',
    '减七经过上行连接': 'Diminished Seventh Passing Ascent',
    '福音灵魂乐进行': 'Gospel Soul Progression',
    '灵魂乐推进下行': 'Soul Descending Drive',
    '现代四和弦循环': 'Modern Four-Chord Loop',
    '抒情六四一五进行': 'Lyrical vi–IV–I–V',
    '阳光四五三六进行': 'Sunny IV–V–iii–vi',
    '慢板钢琴叙事进行': 'Slow Piano Narrative',
    '卡农流行简化版': 'Simplified Pachelbel Pop',
    '借用降七级色彩': 'Borrowed ♭VII Colour',
    '都市轻快律动': 'Urban Upbeat Groove',
    '帕赫贝尔卡农全序': 'Full Pachelbel Canon',
    '安达卢西亚下行': 'Andalusian Descent',
    '自然/和声小调交替模进': 'Natural / Harmonic Minor Sequence',
    '巴洛克完全终止式': 'Baroque Perfect Cadence',
    '帕萨卡利亚低音进行': 'Passacaglia Bass Line',
    '那不勒斯六和弦解决': 'Neapolitan Sixth Resolution',
    '变格庄严终止': 'Solemn Plagal Cadence',

    // 内置和弦进行 · J-Pop：进行名称
    '王道进行（4536 情绪推进）': 'Classic Progression (4–5–3–6 Emotional Build)',
    '小恶魔进行（变化属七色彩）': 'Little Devil Progression (Altered Dominant Colour)',
    '小室进行（6451 · 6/8 叙事）': 'Komuro Progression (6–4–5–1 · 6/8 Narrative)',
    '丸之内进行（副属张力）': 'Marunouchi Progression (Secondary Dominant Tension)',
    '王道进行接同主小调终止': 'Classic Progression into Parallel Minor Cadence',
    '卡农进行（低音级进下行）': 'Canon Progression (Stepwise Bass Descent)',
    '华丽副属推进（离调色彩）': 'Elaborate Secondary Dominant Drive (Chromatic Colour)',
    '动漫副歌高燃进行': 'High-Energy Anime Chorus',
    '副属和弦链回转（V7/iii → V7/ii → V）': 'Secondary Dominant Chain Turnaround (V7/iii → V7/ii → V)',
    '借用降六级降七级攀升': 'Borrowed ♭VI–♭VII Ascent',
    '副属和弦链（连续五度离调）': 'Secondary Dominant Chain (Continuous Circle of Fifths)',
    'Blackadder 黑爵士走向': 'Blackadder Dark Jazz Line',
    '涩谷系离调色彩（功能性回收）': 'Shibuya-kei Chromatic Colour (Functional Recovery)',
    '透明感七九和弦流': 'Transparent 7th/9th Chord Flow',
    '小调疾走（副属离调）': 'Minor Drive (Secondary Dominant Detour)',
    '梦幻终点半音落差': 'Dreamy Chromatic Drop at the End',

    // 内置隐藏和弦进行 · 当代 R&B 究极包：名称
    'Neo-Soul · 变化属七链': 'Neo-Soul · Altered Dominant Chain',
    'Neo-Soul · 低位斜杠流动': 'Neo-Soul · Low Slash-Bass Flow',
    'Neo-Soul · 四度堆叠语汇': 'Neo-Soul · Quartal Voicing Vocabulary',
    'Neo-Soul · 小调甘美下行': 'Neo-Soul · Sweet Minor Descent',
    '当代 R&B · 霓虹夜行': 'Contemporary R&B · Neon Night Drive',
    '当代 R&B · 慢摇浮动': 'Contemporary R&B · Slow Sway',
    '当代 R&B · 斜杠低音线条': 'Contemporary R&B · Slash-Bass Line',
    '当代 R&B · 延伸属七回旋': 'Contemporary R&B · Extended Dominant Turnaround',
    '当代 R&B · 慵懒小调色彩': 'Contemporary R&B · Lazy Minor Colour',
    '当代 R&B · 晨光回流': 'Contemporary R&B · Morning Glow Return',

    // 当代 R&B 风格进行中的中文注释
    'Imaj7 6/5（第一转位） - vi7 6/5（第一转位） - IVmaj9 - V7 6/5（第一转位）':
      'Imaj7 6/5 (1st inv.) - vi7 6/5 (1st inv.) - IVmaj9 - V7 6/5 (1st inv.)',
    'Imaj7 6/5（第一转位）': 'Imaj7 6/5 (1st inv.)',
    'vi7 6/5（第一转位）': 'vi7 6/5 (1st inv.)',
    'V7 6/5（第一转位）': 'V7 6/5 (1st inv.)',

    // 内置和弦进行 · 含中文注释的进行说明
    'IVmaj9 - V7sus4 - vi11 - V6（第一转位）': 'IVmaj9 - V7sus4 - vi11 - V6 (1st inv.)',
    'Imaj7 - V6/5/IV（副属第一转位） - IVmaj7 - #IVdim7':
      'Imaj7 - V6/5/IV (secondary dominant 1st inv.) - IVmaj7 - #IVdim7',
    'I - IV - I6/4（终止四六） - V7 - I - IV - V7 - I':
      'I - IV - I6/4 (cadential six-four) - V7 - I - IV - V7 - I',
    'i - V6 - i4/2（第三转位） - iv6 - V7 - i - iv - V7':
      'i - V6 - i4/2 (3rd inv.) - iv6 - V7 - i - iv - V7',
    'i - N6（那不勒斯六） - V7 - i': 'i - N6 (Neapolitan sixth) - V7 - i',
    'IVmaj9 - III7#9 - vi11 - im9（同主小调终止） - ii9 - V7':
      'IVmaj9 - III7#9 - vi11 - im9 (parallel minor cadence) - ii9 - V7',
    'IVmaj9 - V4/2（第三转位） - iii7 - VI7alt - ii9 - V13 - Imaj9':
      'IVmaj9 - V4/2 (3rd inv.) - iii7 - VI7alt - ii9 - V13 - Imaj9',
    'IVmaj9 - V6/5（第一转位） - iii7 - vi11 - bII13/V - V7sus4 - Imaj9':
      'IVmaj9 - V6/5 (1st inv.) - iii7 - vi11 - bII13/V - V7sus4 - Imaj9',
    'vi9 - V6/5（第一转位） - Imaj9 - III7#9 - VI7alt - ii9 - V13 - Imaj9':
      'vi9 - V6/5 (1st inv.) - Imaj9 - III7#9 - VI7alt - ii9 - V13 - Imaj9',
    'Imaj9 6/5（第一转位） - iv9 4/2（第三转位） - bVII13 - Imaj9':
      'Imaj9 6/5 (1st inv.) - iv9 4/2 (3rd inv.) - bVII13 - Imaj9',
    'vi9 6/5（第一转位） - IVmaj9 - Imaj9 6/5（第一转位） - V13':
      'vi9 6/5 (1st inv.) - IVmaj9 - Imaj9 6/5 (1st inv.) - V13',
    'ii9 - iii7 - vi9 - VI7（V7/ii） - ii9': 'ii9 - iii7 - vi9 - VI7 (V7/ii) - ii9',

    // 内置和弦进行 · 含中文注释的罗马数字级数标记
    'vi9 6/5（第一转位）': 'vi9 6/5 (1st inv.)',
    'Imaj7（由 V7sus4 解决）': 'Imaj7 (resolved from V7sus4)',
    'V6（第一转位）': 'V6 (1st inv.)',
    'VI7b13（V7b13/ii）': 'VI7b13 (V7b13/ii secondary dominant)',
    'ii9（回 F 大调）': 'ii9 (return to F major)',
    'V7（回 F 大调）': 'V7 (return to F major)',
    'bII13/V（subV7/V 替代属）': 'bII13/V (subV7/V tritone substitute)',
    'IIIq（四度叠置）': 'IIIq (quartal stack)',
    'viq（四度叠置）': 'viq (quartal stack)',
    'iiq（四度叠置）': 'iiq (quartal stack)',
    'Vq（四度叠置）': 'Vq (quartal stack)',
    'bVI13（小调回转）': 'bVI13 (minor-mode turnaround)',
    'V6/5/IV（副属第一转位）': 'V6/5/IV (secondary dominant 1st inv.)',
    'V6（低音级进下行）': 'V6 (stepwise bass descent)',
    'I6/4（终止四六）': 'I6/4 (cadential six-four)',
    'i4/2（七音低音·第三转位）': 'i4/2 (7th in bass · 3rd inv.)',
    'iv6（第一转位）': 'iv6 (1st inv.)',
    'N6（那不勒斯六）': 'N6 (Neapolitan sixth)',
    'III7b9（V7/vi）': 'III7b9 (V7/vi)',
    'III7#9（V7/vi）': 'III7#9 (V7/vi)',
    'im9（同主小调终止）': 'im9 (parallel minor cadence)',
    'V6/5（第一转位）': 'V6/5 (1st inv.)',
    'iii6/5（第一转位）': 'iii6/5 (1st inv.)',
    'I6/5（第一转位）': 'I6/5 (1st inv.)',
    'V4/2（七音低音·第三转位）': 'V4/2 (7th in bass · 3rd inv.)',
    'VI7（V7/ii）': 'VI7 (V7/ii)',
    'VI7alt（V7/ii）': 'VI7alt (V7/ii)',
    'VII7b9（V7/iii）': 'VII7b9 (V7/iii)',
    'iv6（借用小调）': 'iv6 (modal interchange)',
    'bVImaj9（借用）': 'bVImaj9 (borrowed)',
    'bVII13（借用）': 'bVII13 (borrowed)',
    'VI7#9（V7/ii）': 'VI7#9 (V7/ii)',
    'bVII13（后门属七）': 'bVII13 (backdoor dominant)',
    'iv9（借用小调）': 'iv9 (modal interchange)',
    'bVI13（借用）': 'bVI13 (borrowed)',
    'Imaj9 6/5（第一转位）': 'Imaj9 6/5 (1st inv.)',
    'iv9 4/2（七音低音·第三转位）': 'iv9 4/2 (7th in bass · 3rd inv.)',
    'bVII13（后门属）': 'bVII13 (backdoor dominant)',
};

const PACKS: Record<string, LocalePack> = {
  chs: { version: 2, meta: { code: 'chs', name: '中文' }, strings: {} },
  en: { version: 2, meta: { code: 'en', name: 'English' }, strings: {} },
  fr: { version: 2, meta: frMeta, strings: fr as Record<string, string> },
  jp: { version: 2, meta: jpMeta, strings: jp as Record<string, string> },
};

let currentLocale: Locale = 'chs';
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return currentLocale;
}

export function tr(source: string): string {
  if (currentLocale === 'en') return LEGACY_V1_EN[source] ?? source;
  if (currentLocale === 'chs') return source;
  return PACKS[currentLocale]?.strings[source] ?? source;
}

export function trf(source: string, ...args: Array<string | number>): string {
  return tr(source).replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)] ?? ''));
}

// ---------- 符号键轨 ----------

const CHS = chs as Record<string, string>;
const EN = en as Record<string, string>;

/** 符号键 → 当前语言文案；自定义包按符号键直查 */
function symbolText(key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(CHS, key)) return undefined;
  const builtin = currentLocale === 'en' ? EN : currentLocale === 'chs' ? CHS : undefined;
  const hit = builtin?.[key];
  if (hit !== undefined) return hit;
  const custom = PACKS[currentLocale]?.strings;
  const customHit = custom?.[key];
  if (customHit !== undefined) return customHit;
  return CHS[key];
}

/** 统一解析：符号键优先，未命中则按旧中文原文翻译（迁移期兼容） */
function resolveAny(source: string): string {
  const hit = symbolText(source);
  return hit !== undefined ? hit : tr(source);
}

function format(text: string, args: Array<string | number>): string {
  if (!args.length) return text;
  return text.replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)] ?? ''));
}

/** 取符号键文案。键不存在时按旧中文原文回退，保证迁移期不出现裸键。 */
export function t(key: I18nKey | (string & {}), ...args: Array<string | number>): string {
  return format(resolveAny(key), args);
}

/** 与 t() 同源：词典值可能含标签，由调用方决定写 innerHTML 还是 textContent */
export function tHtml(key: I18nKey | (string & {}), ...args: Array<string | number>): string {
  return t(key, ...args);
}

// ---------- 语言包注册 / 持久化 / 导入导出 ----------

/** 是否已注册该语言（旧地区码按别名归一后判断） */
export function hasLocale(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(PACKS, normalizeLocaleCode(code));
}

/** 已注册语言列表（显示名取自各语言包自身的 meta.name） */
export function listLocales(): LocaleMeta[] {
  return Object.values(PACKS).map((p) => p.meta);
}

/** 运行时注册 / 覆盖一个 v2 语言包；只接受符号键译文表，非符号键直接丢弃 */
export function registerLocale(pack: LocalePack): void {
  if (pack?.version !== 2) throw new Error(t('app.language-pack-unsupported-version'));
  const meta = (pack.meta ?? {}) as Partial<LocaleMeta>;
  const code = normalizeLocaleCode(String(meta.code ?? '').trim());
  if (!code) throw new Error(t('app.language-pack-missing-code'));
  const rawStrings = (pack.strings ?? {}) as Record<string, unknown>;
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawStrings)) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (Object.prototype.hasOwnProperty.call(CHS, k)) strings[k] = v;
  }
  PACKS[code] = {
    version: 2,
    meta: {
      ...meta,
      code,
      name: String(meta.name ?? '').trim() || code,
      dir: meta.dir === 'rtl' ? 'rtl' : 'ltr',
    },
    strings,
  };
}

/** 移除自定义语言（内置语言不可移除） */
export function removeCustomLocale(code: string): void {
  const normalized = normalizeLocaleCode(code);
  if ((BUILTIN_LOCALES as readonly string[]).includes(normalized)) return;
  delete PACKS[normalized];
}

const CUSTOM_LOCALES_KEY_V2 = 'chordflow_custom_locales_v2';

/** 从本地存储恢复用户导入的 v2 语言包 */
export function loadCustomLocales(): void {
  try {
    const raw = localStorage.getItem(CUSTOM_LOCALES_KEY_V2);
    if (!raw) return;
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return;
    list.forEach((p) => {
      try {
        registerLocale(p as LocalePack);
      } catch {
        /* 单条损坏不影响其它语言包 */
      }
    });
  } catch {
    /* 损坏的数据直接忽略，不影响启动 */
  }
}

/** 把已注册的自定义语言包写入本地存储（v2 格式，符号键译文） */
export function saveCustomLocales(): void {
  const custom = Object.values(PACKS)
    .filter((p) => !(BUILTIN_LOCALES as readonly string[]).includes(p.meta.code))
    .map((p) => ({ version: 2 as const, meta: p.meta, strings: p.strings }));
  try {
    localStorage.setItem(CUSTOM_LOCALES_KEY_V2, JSON.stringify(custom));
  } catch {
    /* 存储配额不足时忽略 */
  }
}

/** 按 v2 规则清理译文表：只保留已存在的符号键 */
function buildLocalePack(meta: Partial<LocaleMeta>, strings: Record<string, unknown>): LocalePack {
  const code = normalizeLocaleCode(String(meta.code ?? '').trim());
  if (!code) throw new Error(t('app.language-pack-missing-code'));
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(strings)) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (Object.prototype.hasOwnProperty.call(CHS, k)) clean[k] = v;
  }
  return {
    version: 2,
    meta: {
      code,
      name: String(meta.name ?? code).trim() || code,
      dir: meta.dir === 'rtl' ? 'rtl' : 'ltr',
    },
    strings: clean,
  };
}

/**
 * 解析用户自定义语言包 JSON（仅 v2）：
 * { version: 2, meta: { code, name, dir }, strings: { 符号键: 译文 } }
 * 旧版 v1（中文原文做键）不再兼容，直接报错提示重新导出模板。
 */
export function parseLocalePack(text: string): LocalePack {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(t('app.language-pack-invalid-json'));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 2) {
    throw new Error(t('app.language-pack-unsupported-version'));
  }
  const meta = (raw.meta ?? {}) as Partial<LocaleMeta>;
  const strings = (raw.strings ?? {}) as Record<string, unknown>;
  if (typeof strings !== 'object' || strings === null || Array.isArray(strings)) {
    throw new Error(t('app.language-pack-unsupported-version'));
  }
  return buildLocalePack(meta, strings);
}

/** 导出语言包模板（v2）：meta + 全部符号键（译值留空），按域/字母排序 */
export function exportLocaleTemplate(): string {
  const strings: Record<string, string> = {};
  Object.keys(CHS)
    .sort()
    .forEach((k) => {
      strings[k] = '';
    });
  return JSON.stringify(
    { version: 2, meta: { code: 'xx', name: 'Your Language', dir: 'ltr' }, strings },
    null,
    2
  );
}

export function setLocale(locale: Locale): void {
  // 未注册的语言（自定义包被移除等）安全回退到源语言；旧地区码自动归一
  const normalized = normalizeLocaleCode(locale);
  currentLocale = hasLocale(normalized) ? normalized : 'chs';
  document.documentElement.lang = currentLocale;
  document.documentElement.dir = PACKS[currentLocale].meta.dir ?? 'ltr';
  document.title = t('app.chordflow-go');
  const meta = document.querySelector('meta[name="description"]');
  if (meta) meta.setAttribute('content', t('app.chordflow-go-2'));
  applyI18n(document);
  listeners.forEach((fn) => fn());
}

export function onLocaleChange(fn: () => void): void {
  listeners.add(fn);
}

/**
 * DOM 绑定约定（docs/i18n符号键迁移方案.md §3.4 / §3.5）：
 * - data-i18n="key"                     元素纯文本，applyI18n 写入首段文本节点
 * - data-i18n-html="key"                含内嵌标签的文案，applyI18n 写入 innerHTML
 * - data-i18n-attr="attr:key;attr:key"  属性译文（data-tip / aria-label / title / placeholder 等）
 *
 * JS 动态写入（setI18nText / setI18nAttr）会同步更新同一条绑定，切语言时仍按符号键重译；
 * 传入的若不是符号键（用户内容、拼接成的动态文本），只写当前值、不建立绑定。
 *
 * 已被 JS 用 textContent / setAttribute 直接改写的已绑定元素：当前值既不是源文案也不是
 * 上次写入值时跳过，不夺回控制权（避免切换语言把展开的答案、进行名、状态文案冲掉）。
 */
const textApplied = new WeakMap<Element, string>();
const htmlApplied = new WeakMap<Element, string>();
const attrApplied = new WeakMap<Element, Map<string, string>>();

export interface I18nAttrBinding {
  attr: string;
  key: string;
}

function isSymbolKey(key: string): key is I18nKey {
  return Object.prototype.hasOwnProperty.call(chs, key);
}

function sourceOf(key: string): string {
  return isSymbolKey(key) ? chs[key] : key;
}

export function parseAttrBindings(spec: string | null): I18nAttrBinding[] {
  if (!spec) return [];
  const out: I18nAttrBinding[] = [];
  spec.split(';').forEach((part) => {
    const i = part.indexOf(':');
    if (i <= 0) return;
    const attr = part.slice(0, i).trim();
    const key = part.slice(i + 1).trim();
    if (attr && key) out.push({ attr, key });
  });
  return out;
}

function serializeAttrBindings(list: I18nAttrBinding[]): string {
  return list.map((b) => `${b.attr}:${b.key}`).join(';');
}

function recordAttrApplied(el: Element, attr: string, value: string): void {
  let rec = attrApplied.get(el);
  if (!rec) { rec = new Map(); attrApplied.set(el, rec); }
  rec.set(attr, value);
}

/** 按显式绑定重译 root 内的文案与属性（默认整页）；不扫描未绑定的游离文本。 */
export function applyI18n(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n') ?? '';
    if (!key) return;
    const node = el.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const cur = (node.nodeValue ?? '').trim();
    const last = textApplied.get(el);
    if (cur !== sourceOf(key).trim() && cur !== last) return;
    const next = t(key);
    if (node.nodeValue !== next) node.nodeValue = next;
    textApplied.set(el, next);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html') ?? '';
    if (!key) return;
    const cur = el.innerHTML;
    const last = htmlApplied.get(el);
    if (cur !== sourceOf(key) && cur !== last) return;
    const next = tHtml(key);
    if (cur !== next) el.innerHTML = next;
    htmlApplied.set(el, next);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-attr]').forEach((el) => {
    parseAttrBindings(el.getAttribute('data-i18n-attr')).forEach(({ attr, key }) => {
      const cur = el.getAttribute(attr) ?? '';
      const last = attrApplied.get(el)?.get(attr);
      if (cur !== sourceOf(key) && cur !== last) return;
      const next = t(key);
      if (cur !== next) el.setAttribute(attr, next);
      recordAttrApplied(el, attr, next);
    });
  });
}

/** 动态设置文案：传符号键时同步 data-i18n 绑定；传普通文本（用户内容等）只写值、清掉旧绑定 */
export function setI18nText(el: Element, source: string): void {
  const next = resolveAny(source);
  const node = el.firstChild;
  if (node && node.nodeType === Node.TEXT_NODE) {
    if (node.nodeValue !== next) node.nodeValue = next;
  } else if (!el.firstElementChild) {
    el.textContent = next;
  } else {
    // 元素内含结构性子节点：沿用旧行为，不改结构也不建立绑定
    return;
  }
  if (isSymbolKey(source)) {
    el.setAttribute('data-i18n', source);
    textApplied.set(el, next);
  } else {
    el.removeAttribute('data-i18n');
    textApplied.delete(el);
  }
}

/** 动态设置可翻译属性：传符号键时同步 data-i18n-attr 绑定；传普通文本只写值、解除该属性的绑定 */
export function setI18nAttr(el: Element, attr: string, source: string): void {
  const next = resolveAny(source);
  el.setAttribute(attr, next);
  const rest = parseAttrBindings(el.getAttribute('data-i18n-attr')).filter((b) => b.attr !== attr);
  if (isSymbolKey(source)) {
    rest.push({ attr, key: source });
    el.setAttribute('data-i18n-attr', serializeAttrBindings(rest));
    recordAttrApplied(el, attr, next);
  } else {
    if (rest.length) el.setAttribute('data-i18n-attr', serializeAttrBindings(rest));
    else el.removeAttribute('data-i18n-attr');
    attrApplied.get(el)?.delete(attr);
  }
}