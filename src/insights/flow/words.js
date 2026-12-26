/**
 * The words of prompts, for Wrapped and the Network view: wording that says the last reply missed,
 * a short "go on", and the words that say what was wanted. Signals from wording, never a judgement.
 */
import path from 'node:path';

/**
 * Lower case without Turkish and other accents, so "Hâlâ", "HALA" and "hala" match, and an
 * English word in capitals is not lowered to a dotless ı.
 */
export function fold(text) {
  return String(text || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i');
}

/**
 * Wording that says the previous reply did not do what was asked. Only clear markers: words
 * like "fix" or "error" also start new work, so they do not count on their own.
 */
const CORRECTION_PHRASES = [
  // Turkish (folded)
  'olmadi', 'olmamis', 'olmuyor', 'calismiyor', 'calismadi', 'calismiyo', 'tekrar dene', 'yanlis',
  'geri al', 'bozuldu', 'bozdun', 'bozulmus', 'istemedim', 'boyle degil', 'oyle degil', 'ayni hata',
  'duzelmedi', 'degismedi', 'gorunmuyor', 'kayboldu', 'hic olmamis', 'eskisi gibi',
  // English
  "doesn't work", 'does not work', "didn't work", 'did not work', 'not working', "isn't working",
  'broken', 'wrong', 'revert', 'undo', "that's not", 'that is not', 'same error', 'no change',
  'nothing changed', 'not what i'
];
/**
 * Words that say it only next to a failure: "still crashes", "yine hata veriyor" are
 * corrections; "run the tests again", "yine şunu da ekle", "still need a dark mode" are not.
 */
const WEAK_CORRECTION_MARKERS = ['hala', 'yine', 'gene', 'hayir', 'still', 'again', "didn't", 'did not'];
const FAILURE_CUE =
  /(^|[^a-z0-9])([a-z]+(miyor|muyor|miyo|muyo|madi|medi|mamis|memis)[a-z]*|degil|yok|hata[a-z]*|sorun[a-z]*|ayni|not|no|never|nothing|fail[a-z]*|crash[a-z]*|error[a-z]*|broke[a-z]*|wrong|same|bug[a-z]*|blank|empty|slow[a-z]*|yavas[a-z]*|missing|eksik[a-z]*|ignor[a-z]*|stuck|takil[a-z]*|hangs|hanging|hung|bozuk[a-z]*|kotu)([^a-z0-9]|$)|n't([^a-z0-9]|$)/;

/** Short replies that carry on with the same work. */
const CONTINUE_PHRASES = new Set([
  'devam', 'devam et', 'evet', 'tamam', 'olur', 'peki', 'baslayalim', 'basla', 'onayliyorum',
  'continue', 'go on', 'go ahead', 'yes', 'ok', 'okay', 'sure', 'proceed', 'do it'
]);

/** Words that say little about what was wanted (folded). */
const STOPWORDS = new Set(
  (
    // Turkish
    've veya ile ama fakat ancak de da ki mi mu mı mü bu su o bir iki her hic cok az daha en ise icin gibi kadar ' +
    'sonra once simdi artik zaten hem ya ne neden nasil nerede hangi kim bana beni benim sana seni senin onu onun ' +
    'bunu bunun sunu biz siz onlar bizim sizin olan olarak oldu olsun olmasi olmali olabilir var yok mi misin musun ' +
    'mısın lutfen sadece bile bunlari sunlari seyi sey seyler sekilde gore yap yapar yapalim yapmak yaptin yapsin ' +
    'et eder etmek etti edelim istiyorum isterim istedim gerek gerekiyor lazim tum butun hepsi icinde uzerinde ' +
    'altinda yeni eski ayni baska diger kendi boyle soyle oyle iste hadi bak bakalim tane kez defa '
    // English
    + 'the and or but for with from into onto this that these those there here then than when what which who why ' +
    'how where you your yours me my mine we our they their them it its is are was were be been being do does did ' +
    'done have has had can could should would will shall may might must not no yes please just also only some any ' +
    'all each every more most other such own same so too very about above after again against before below ' +
    'between both during out over under until while use using make made need needs want like now new get got let ' +
    'add added keep put set change try see show thing things way ekle ekledim koy gozuksun olsun sey ' +
    // Short answers and connecting words, in both
    'devam peki yani eger cunku ben buna bunda bundan buraya burada burasi suraya surada ona onda ondan orada senden benden bizden ' +
    'istedigim istedigin istiyorsan istersen edebilirsin yapabilirsin gecebilirsin baslayabilirsin yazabilirsin verebilirsin olabilirsin ' +
    'edebilir yapabilir miyiz misiniz birde tamam evet tabi tabii bence mesela ornegin acaba suan halen kisim kismi kisminda kisimda ' +
    'siradaki sirada kaldigin yerden adim adima ettim yaptim attim verdim soyle sekli haline halde olan oluyor olsa olursa ' +
    'because okay continue please going want lets let’s could maybe also really image '
  )
    .split(/\s+/)
    .filter(Boolean)
    .map(fold)
);

for (const phrase of [...CORRECTION_PHRASES, ...WEAK_CORRECTION_MARKERS]) {
  if (!phrase.includes(' ')) STOPWORDS.add(fold(phrase));
}

/** Whether a folded word says little about what was wanted. */
export const isStopword = (folded) => STOPWORDS.has(folded);

/** The phrase as whole words (folded text). */
function hasPhrase(foldedText, phrase) {
  for (let i = foldedText.indexOf(phrase); i >= 0; i = foldedText.indexOf(phrase, i + 1)) {
    const before = i === 0 ? ' ' : foldedText[i - 1];
    const after = foldedText[i + phrase.length] || ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}

/** The person's own lines: a quoted one ("> …") repeats what someone else wrote. */
function withoutQuotes(text) {
  return String(text || '').replace(/^[ \t]*>.*$/gm, ' ');
}

/** Whether a prompt says the previous reply missed. */
export function isCorrectionPrompt(text) {
  const folded = ` ${fold(withoutQuotes(text))} `;
  if (CORRECTION_PHRASES.some((p) => hasPhrase(folded, fold(p)))) return true;
  return WEAK_CORRECTION_MARKERS.some((p) => hasPhrase(folded, fold(p))) && FAILURE_CUE.test(folded);
}

/** Whether a prompt only carries on with the same work. */
export function isContinuePrompt(text) {
  const folded = fold(text).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return folded.length > 0 && folded.length <= 40 && (CONTINUE_PHRASES.has(folded) || [...CONTINUE_PHRASES].some((p) => folded.startsWith(`${p} `) && folded.length <= p.length + 12));
}

/** Web addresses, and the paths of pictures dropped into a prompt (they may hold spaces). */
const PASTED_ADDRESS = /\b(?:https?|file):\/\/\S+/gi;
const PASTED_PICTURE = /(?:~|\/)[^\n"'`<>]{0,1024}?\.(?:png|jpe?g|heic|gif|webp|tiff?|mov|mp4)\b/gi;

/**
 * The words of a prompt that may say what was wanted: no stopwords, no correction markers,
 * three letters or more. File names and paths are kept whole. Returns Map(folded -> shown).
 */
export function contentWords(text) {
  const out = new Map();
  let raw = String(text || '').replace(PASTED_ADDRESS, ' ').replace(PASTED_PICTURE, ' ');
  // File names and paths first, whole: a folder's name on the way to a file is not a word
  raw = raw.replace(/[\w.\-/~]+/g, (run) => {
    // Up to its last ending. Looked for by itself: one pattern for the whole name takes minutes
    // on a long text without spaces (a pasted key or picture)
    let end = 0;
    for (const m of run.matchAll(/(?<=[\w-])\.[a-z0-9]{1,6}(?!\w)/gi)) end = m.index + m[0].length;
    if (!end) return run;
    const file = run.slice(0, end);
    const name = path.basename(file);
    if (/[a-z]/i.test(name) && name.length >= 3) out.set(fold(name), name);
    return (file.includes('/') ? ' ' : file) + run.slice(end);
  });
  raw = raw.replace(/(^|[\s"'`(])~?(?:\/[^\s/"'`)]+){2,}\/?/g, '$1 ');
  for (const m of raw.matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu)) {
    const word = m[0];
    const key = fold(word);
    if (key.length < 3 || /^\d+$/.test(key) || STOPWORDS.has(key)) continue;
    if (key.length >= 16 && /\d/.test(key) && !/[-_]/.test(key)) continue; // An ID
    // Turkish lowering only where the word shows it is Turkish: "Image" has no dotless ı
    if (!out.has(key)) out.set(key, /[çğışöüİ]/i.test(word.replace(/I/g, '')) ? word.toLocaleLowerCase('tr') : word.toLowerCase());
  }
  return out;
}
