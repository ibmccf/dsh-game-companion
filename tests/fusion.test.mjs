// Smoke test for the OCR-subtitle / ASR-transcript fusion shipped in index.js.
// The helpers live inside the plugin's apply() closure, so this test extracts
// their source text and evaluates it, keeping the test tied to the real code.
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const startMarker = '/** Compare text ignoring punctuation, spaces, and symbols. */'
// Ends at the next section: everything between is the fusion helpers, and the
// filter aliases after it reference imports this sandbox does not have.
const endMarker = '// ---- picture text: line-level de-duplication'
const start = source.indexOf(startMarker)
const end = source.indexOf(endMarker)
if (start < 0 || end < 0) throw new Error('fusion helpers not found in index.js')
const block = source.slice(start, end)
const factory = new Function(`${block}; return { fuseSpeechWithSubtitles, textSimilarity, normalizeForCompare };`)
const { fuseSpeechWithSubtitles, textSimilarity } = factory()

let failures = 0
const check = (name, condition) => {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}`)
  if (!condition) failures += 1
}

// Punctuation and spacing never matter.
check('identical text after normalisation', textSimilarity('「哪里有天才」', '哪里有天才') === 1)
check('unrelated texts score low', textSimilarity('您就这么大', '中木人呐') < 0.2)

// Same line: ASR has errors, subtitle is exact -> subtitle wins.
const subtitles = [{ at: 1_000, text: '哪里有天才，我不过是把别人喝咖啡的时间都用在工作上' }]
const transcripts = [{
  id: 1,
  t: 1_200,
  durSec: 3,
  ms: 900,
  text: '还说哪里有什么天才这就有我不过是把别人喝咖啡的时间',
  lowConfidence: true,
}]
const fused = fuseSpeechWithSubtitles(transcripts, subtitles)
check('same line prefers the subtitle', fused[0].source === 'ocr')
check('fused text equals the subtitle', fused[0].text === subtitles[0].text)
check('original transcript kept for reference', fused[0].asrText === transcripts[0].text)
check('OCR correction clears low-confidence marker', fused[0].lowConfidence === undefined)
check('similarity reported', typeof fused[0].similarity === 'number')

// Different text: the subtitle is probably unrelated page text -> ASR wins.
const otherSubtitles = [{ at: 1_000, text: '中木人呐？！' }]
const fusedOther = fuseSpeechWithSubtitles(transcripts, otherSubtitles)
check('unrelated subtitle keeps the transcript', fusedOther[0].source === 'asr')
check('transcript text unchanged', fusedOther[0].text === transcripts[0].text)

// A subtitle outside the utterance window is never matched.
const farSubtitles = [{ at: 60_000, text: subtitles[0].text }]
const fusedFar = fuseSpeechWithSubtitles(transcripts, farSubtitles)
check('time window excludes distant subtitles', fusedFar[0].source === 'asr')

// The same subtitle is not re-assigned to a second close utterance.
const twoLines = [
  { id: 1, t: 1_200, durSec: 2, ms: 800, text: '哪里有天才我不过是把别人喝咖啡的时间' },
  { id: 2, t: 3_000, durSec: 2, ms: 800, text: '哪里有天才我不过是把别人喝咖啡的时间' },
]
const fusedTwice = fuseSpeechWithSubtitles(twoLines, subtitles)
check('first utterance takes the subtitle', fusedTwice[0].source === 'ocr')
check('second close utterance falls back to ASR', fusedTwice[1].source === 'asr')

if (failures > 0) {
  console.error(`${failures} fusion assertion(s) failed`)
  process.exit(1)
}
console.log('FUSION OK')
