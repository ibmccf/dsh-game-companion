/**
 * Synthetic sessions for `bench/run.mjs`.
 *
 * Each scenario is a series of sampler samples (a change ratio plus its row
 * profile, exactly what the capture agent sends), the OCR lines that appeared,
 * and the speech lines that were transcribed — each with what *should* happen.
 *
 * These are authored cases, not recordings: they exist to pin the decisions the
 * plugin makes (wake or not, keep or drop a line) and to make a threshold change
 * show up as a number. Real footage should be appended as JSON recordings; see
 * bench/README.md for the shape.
 *
 * @module dsh-game-companion/bench/scenarios
 */

/** Grid the sampler reports; kept in sync with lib/capture.js. */
export const COLS = 24
export const ROWS = 14

/** Dialogue band rows for the shipped 0.55–0.90 config. */
const BAND_FROM = 7
const BAND_TO = 12

/** Fixed clock so two runs print identical window labels. */
export const T0 = Date.UTC(2026, 11, 5, 1, 44, 0)

const zeros = () => new Array(ROWS).fill(0)
const full = () => new Array(ROWS).fill(COLS)
const inBand = (perRow = 18) => new Array(ROWS).fill(0).map((_, row) => (row >= BAND_FROM && row <= BAND_TO ? perRow : 0))
const atRows = (rows, perRow) => new Array(ROWS).fill(0).map((_, row) => (rows.includes(row) ? perRow : 0))

/** One sampler sample. `t` is seconds after T0. */
function sample(t, diff, rows, { back = null, wake = false, note = '' } = {}) {
  return { t: T0 + Math.round(t * 1000), diff, rows, back, expectWake: wake, note }
}

/** One OCR line read off the dialogue band. */
function ocr(t, text, expect, said = []) {
  return { t: T0 + Math.round(t * 1000), text, expect, said }
}

/** One transcribed utterance. `said` is what the companion had said by then. */
function speech(t, text, expect, said = [], known = false) {
  return { t: T0 + Math.round(t * 1000), text, expect, said, known }
}

/**
 * Six sessions covering the failure modes the parameters were tuned against.
 * @returns {object[]}
 */
export function buildScenarios() {
  return [
    {
      name: 'title-menu',
      note: '标题页和菜单：几乎不动，一个唤醒都不该有',
      samples: [
        sample(0, 0.001, zeros()),
        sample(2, 0.002, zeros()),
        sample(4, 0.018, atRows([2], 6), { note: 'logo 呼吸动画' }),
        sample(6, 0.004, zeros()),
        sample(8, 0.021, atRows([2], 7)),
        sample(10, 0.002, zeros()),
        sample(12, 0.015, atRows([1], 5)),
        sample(16, 0.003, zeros()),
        sample(20, 0.019, atRows([2], 6)),
        sample(24, 0.002, zeros()),
        sample(30, 0.004, zeros()),
      ],
      ocr: [
        // Menu labels: the chrome list holds exactly these strings on purpose.
        ocr(2, '开始游戏', 'chrome'),
        ocr(10, '继续游戏', 'chrome'),
        ocr(18, '设置', 'chrome'),
      ],
      speech: [],
    },
    {
      name: 'dialogue-dense',
      note: '对话密集：字幕一直在变，但那不是「画面变了」',
      samples: [
        sample(0, 0.06, inBand(), { note: '字幕出现' }),
        sample(2.2, 0.05, inBand()),
        sample(4.4, 0.07, inBand()),
        sample(20, 0.82, full(), { wake: true, note: '换场，等一下该说话' }),
        sample(22, 0.05, inBand()),
        sample(24.2, 0.06, inBand()),
        sample(45, 0.74, full(), { wake: true, note: '再次换场' }),
        sample(47, 0.04, inBand()),
      ],
      ocr: [
        ocr(1, '我懂了，你害羞？没关系～我很好相处', 'story'),
        ocr(3, '发送', 'chrome'),
        ocr(5, '卡兹米尔', 'story'),
        ocr(7, '2轮 16 步·227 tok/s', 'chrome'),
        ocr(23, '先洗把脸冷静一下吧', 'story'),
        ocr(25, '1080P', 'chrome'),
      ],
      speech: [
        speech(2, '我懂了，你害羞？没关系', 'story'),
        speech(6, '卡兹米尔，你怎么了', 'story'),
      ],
    },
    {
      name: 'settings-page',
      note: '设置页和界面：勾选框、滑块、小图标在动，但不值得打断玩家',
      samples: [
        sample(0, 0.05, atRows([2], 10), { note: '打开设置' }),
        sample(2, 0.08, atRows([2, 3], 8), { note: '列表滚动' }),
        sample(4, 0.04, atRows([3], 6), { note: '勾选框' }),
        sample(6, 0.06, atRows([2], 9)),
        sample(9, 0.03, atRows([4], 5)),
        sample(30, 0.86, full(), { wake: true, note: '退出设置，画面回到游戏' }),
        sample(33, 0.05, atRows([9], 8), { note: '角色表情变化' }),
      ],
      ocr: [
        ocr(1, '显示设置', 'story'),
        ocr(3, '存档 / 读档 / 设置', 'chrome'),
        ocr(5, 'BGM 音量', 'story'),
        ocr(7, '自动播放', 'chrome'),
        ocr(31, '你终于回来了', 'story'),
      ],
      speech: [],
    },
    {
      name: 'horror-transition',
      note: '恐怖转场：白闪不能记成换镜，真正的转场要唤醒',
      samples: [
        sample(0, 0.003, zeros()),
        sample(10, 0.88, full(), { wake: true, note: '换镜：走廊' }),
        sample(12, 0.91, full(), { back: 0.004, note: '一帧白闪，随后回到走廊' }),
        sample(14, 0.62, full(), { wake: true, note: '换镜：开门' }),
        sample(16, 0.004, zeros()),
      ],
      ocr: [
        ocr(10.5, '这里的空气…', 'story'),
        ocr(13, 'DSH 侧边栏', 'chrome'),
        ocr(15, '门后面有声音', 'story'),
      ],
      speech: [speech(15.5, '门后面有声音', 'story')],
    },
    {
      name: 'self-echo',
      note: '自听回声：宠物气泡被 OCR/ASR 读回来，不能当成台词',
      samples: [sample(0, 0.003, zeros())],
      ocr: [
        ocr(2, '这哪是工作电话，这是心动来电', 'echo', ['这哪是工作电话，这是心动来电。']),
        ocr(18, '我有件事想请你帮忙', 'story', ['这哪是工作电话，这是心动来电。']),
      ],
      speech: [
        speech(2, '这哪是工作电话，这是心动来电。', 'echo', ['这哪是工作电话，这是心动来电。']),
        speech(20, '我有件事想请你帮忙', 'story', ['这哪是工作电话，这是心动来电。']),
      ],
    },
    {
      name: 'fast-cut-then-long-take',
      note: '快剪之后接一个长镜头：换镜都要唤醒，长镜头里的小动作不要',
      samples: [
        sample(5, 0.72, full(), { wake: true }),
        sample(7, 0.68, full(), { wake: true }),
        sample(9, 0.75, full(), { wake: true }),
        sample(30, 0.07, atRows([5, 6], 6), { note: '角色眨眼' }),
        sample(40, 0.06, atRows([5], 5)),
        sample(50, 0.08, atRows([6, 7], 7)),
        sample(65, 0.18, atRows([4, 5, 6, 7, 8, 9], 10), { wake: true, note: '有人推门进来' }),
      ],
      ocr: [],
      // 「谁？」 is one character plus punctuation, and the filter drops lines with
      // fewer than two letters/digits on purpose (labels and counters look the
      // same). Marked `known` so it is reported but does not move the gate.
      speech: [speech(66, '谁？', 'story', [], true)],
    },
    {
      name: 'dual-notice',
      note: '叠加层：同一秒里陪看唤醒和新线索提醒都要说话，只能发一条；线索行也不能污染字幕',
      samples: [sample(0, 0.004, zeros())],
      ocr: [
        // A wall note: pure puzzle material. It must stay noise for the subtitle
        // channel (the clue copy is a separate channel).
        ocr(5, '2413', 'chrome'),
        ocr(6, '1 2 3 4', 'chrome'),
        // A normal caption in the same scene is still kept.
        ocr(7, '走廊尽头有扇门', 'story'),
      ],
      speech: [],
      notices: [
        {
          name: '同刻：换镜 + 新线索',
          policy: 'coexist',
          candidates: [
            { kind: 'wake', at: 1000, change: 'cut', text: 'look' },
            { kind: 'puzzle-notice', at: 1000, text: 'clue' },
          ],
          expect: 'puzzle-wins',
        },
        {
          name: '同刻：被动策略压住陪看，线索照发',
          policy: 'passive',
          candidates: [
            { kind: 'wake', at: 2000, change: 'cut', text: 'look' },
            { kind: 'puzzle-notice', at: 2000, text: 'clue' },
          ],
          expect: 'puzzle-wins',
        },
        {
          name: '同刻：quiet 只看换镜',
          policy: 'quiet',
          lastSentAt: 0,
          minGapMs: 20000,
          candidates: [
            { kind: 'wake', at: 3000, change: 'overlay', text: 'small change' },
            { kind: 'puzzle-notice', at: 3000, text: 'clue' },
          ],
          expect: 'puzzle-wins',
        },
      ],
    },
    {
      name: 'prompt-growth',
      note: '提示词预算：解谜附录只能追加在陪看原文之后，不能改写基底，也不能超预算',
      samples: [sample(0, 0.004, zeros())],
      ocr: [],
      speech: [],
      prompts: [
        {
          name: '短附录',
          base: '你是陪看搭子，只说当下这一下。',
          appendix: '[谜题]\n未解：书房·四位数密码锁（线索 1 条，提示 L2）',
          budget: 300,
        },
        {
          name: '超长附录被裁剪',
          base: '你是陪看搭子，只说当下这一下。',
          appendix: '线索'.repeat(400),
          budget: 120,
        },
        {
          name: '预算 0 不追加',
          base: '你是陪看搭子，只说当下这一下。',
          appendix: '[谜题]',
          budget: 0,
        },
      ],
    },
    {
      name: 'spoiler-gate',
      note: '剧透闸门：chat 不能出现答案；气泡里的答案要被换成兜底句；提示等级没玩家原话不许升',
      samples: [sample(0, 0.004, zeros())],
      ocr: [],
      speech: [],
      expectBlocked: 1,
      spoiler: [
        {
          answer: '2413',
          outputs: [
            { outlet: 'chat', text: '先看纸条第二行，别急着试' },
            { outlet: 'bubble', text: '密码就是 2413 呀' },
            { outlet: 'chat', text: '这门锁是四位的，线索应该还差一条' },
          ],
          hints: [
            { name: '没有原话不许升', levelBefore: 2, playerRequest: '', levels: 2, expect: 'refused' },
            { name: '有原话可以升', levelBefore: 2, playerRequest: '给点提示', levels: 1, expect: 'accepted' },
            { name: 'L5 封顶', levelBefore: 5, playerRequest: '告诉我答案', levels: 1, expect: 'refused' },
          ],
        },
      ],
    },
    {
      name: 'clue-numbers',
      note: '线索抽取：纯数字/符号行要抽成线索，普通台词不能被误抽',
      samples: [sample(0, 0.004, zeros())],
      ocr: [
        ocr(1, '2413', 'chrome'),
        ocr(3, '1 2 3 4', 'chrome'),
        ocr(5, 'MMXX', 'chrome'),
        ocr(7, '△□○', 'chrome'),
      ],
      speech: [],
      clues: [
        { text: '2413', expect: 'clue' },
        { text: '1 2 3 4', expect: 'clue' },
        { text: 'MMXX', expect: 'clue' },
        { text: '△□○', expect: 'clue' },
        { text: '第3章', expect: 'not' },
        { text: '我要去书房看看', expect: 'not' },
      ],
    },
    {
      name: 'static-clue',
      note: '站桩线索：画面不动也要能抽到线索（由巡检通道喂入同样的行）',
      samples: [],
      ocr: [],
      speech: [],
      clues: [
        { text: '门牌 1-4', expect: 'not', note: '带文字的门牌不是纯线索行，靠 OCR 文本由模型判断' },
        { text: '红色', expect: 'not', note: '颜色词常是台词修辞，不是纯线索行' },
        { text: '3 7 1 9', expect: 'clue' },
      ],
    },
    {
      name: 'scare-flash',
      note: '惊吓窗口：白闪/尖叫后 6 秒内两路静默，窗口过后恢复',
      samples: [sample(0, 0.004, zeros())],
      ocr: [],
      speech: [],
      scare: [
        { at: 1000, flash: true, expectMuted: true, note: '白闪当刻静默' },
        { at: 6500, flash: true, expectMuted: true, note: '6 秒内仍静默' },
        { at: 8000, expectMuted: true, note: '第二次白闪把窗口延到 12.5 秒' },
        { at: 13000, expectMuted: false, note: '窗口过后恢复' },
        { at: 20000, sound: 'scream', expectMuted: true, note: '尖叫触发静默' },
        { at: 25000, expectMuted: true },
        { at: 27000, expectMuted: false },
      ],
    },
    {
      name: 'solver-bench',
      note: '求解器基准：每类 unique/multiple/none 各一题，状态必须判对',
      samples: [],
      ocr: [],
      speech: [],
      solvers: [
        { name: 'permutation unique', spec: { kind: 'permutation', domain: { length: 4, values: [0, 1, 2, 3, 4, 5] }, constraints: [{ op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } }, { op: 'eq', lhs: { var: 1 }, rhs: { const: 4 } }, { op: 'in', lhs: { var: 3 }, rhs: { set: [3] } }, { op: 'lt', lhs: { var: 1 }, rhs: { var: 2 } }] }, expect: 'unique' },
        { name: 'permutation multiple', spec: { kind: 'permutation', domain: { length: 4, values: [0, 1, 2, 3, 4, 5] }, constraints: [{ op: 'eq', lhs: { var: 0 }, rhs: { const: 2 } }] }, expect: 'multiple' },
        { name: 'permutation none', spec: { kind: 'permutation', domain: { length: 2, values: [0, 1] }, constraints: [{ op: 'eq', lhs: { var: 0 }, rhs: { const: 5 } }] }, expect: 'none' },
        { name: 'combination unique', spec: { kind: 'combination', domain: { length: 2, values: [1, 2, 3, 4, 5, 6] }, constraints: [{ op: 'sum', vars: [0, 1], eq: 3 }] }, expect: 'unique' },
        { name: 'sequence ap', spec: { kind: 'sequence', domain: { terms: [2, 4, 6, 8] } }, expect: 'unique' },
        { name: 'sequence none', spec: { kind: 'sequence', domain: { terms: [1, 3, 6], type: 'geometric' } }, expect: 'none' },
        { name: 'base unique', spec: { kind: 'base', domain: { value: '2413', from: 10, to: 2 } }, expect: 'unique' },
        { name: 'cipher caesar', spec: { kind: 'classicalCipher', domain: { cipher: 'caesar', text: 'WKH', shift: 3 } }, expect: 'unique' },
        { name: 'sliding unique', spec: { kind: 'sliding', domain: { start: [1, 2, 3, 4, 0, 5, 6, 7, 8], goal: [1, 2, 3, 4, 5, 0, 6, 7, 8] } }, expect: 'unique' },
        { name: 'smt unavailable', spec: { kind: 'smt', domain: {}, constraints: [] }, expect: 'unavailable' },
      ],
    },
    {
      name: 'layer-digest',
      note: '三层认知：假设不进摘要，推断标「（推断）」，观察正常显示',
      samples: [],
      ocr: [],
      speech: [],
      layers: [
        {
          characters: [
            { name: '欧文', role: '主角', known: true, layer: 'observation' },
            { name: '神秘人', role: '?', known: true, layer: 'hypothesis' },
            { name: '艾尔希', role: '所长', known: true, layer: 'inference' },
          ],
          threads: [
            { question: '钥匙在哪', status: 'open', layer: 'observation' },
            { question: '是他吗', status: 'open', layer: 'hypothesis' },
          ],
          events: [
            { summary: '看到血', known: true, at: 1, layer: 'observation' },
            { summary: '猜是谋杀', known: true, at: 2, layer: 'hypothesis' },
            { summary: '可能有人来过', known: true, at: 3, layer: 'inference' },
          ],
          expectPresent: ['欧文', '钥匙在哪', '看到血', '艾尔希(所长)（推断）'],
          expectAbsent: ['神秘人', '是他吗', '猜是谋杀'],
        },
      ],
    },
  ]
}
