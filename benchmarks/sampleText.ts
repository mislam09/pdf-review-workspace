import { between, pick, type Random } from './random';

const WORDS = (
  'the of and to in a is that for with as on by this from are be at which or an was not have it can more has ' +
  'results method section figure table model data value measure sample study system process report limit range ' +
  'document review change version record source device server client account file page mark comment order state ' +
  'approximately consequently independent significant alternative requirement assumption implementation'
).split(' ');

/** Things people write next to a text. A few are not in English, because those take more bytes per letter. */
const REMARKS = [
  'Please define this term before it is used.',
  'The number here does not match the one in table 3.',
  'Is there a source for this claim?',
  'I would move this paragraph to the introduction.',
  'Good point, but the wording is hard to follow.',
  'Typo.',
  'This contradicts what section 2 says about the limits.',
  'Can we show the units on both axes?',
  'The legend covers the last two data points.',
  'Shorten this to one sentence.',
  'Agreed.',
  'I checked the calculation again and get a slightly different result.',
  'What happens if the connection is lost at this point?',
  'We should mention that the sample was small.',
  'Bitte die Abkürzung beim ersten Auftreten ausschreiben.',
  'Проверьте, пожалуйста, это значение.',
  'この図の出典を追加してください。',
  'Remove the comma.',
  'This is the most important result and it deserves its own figure.',
  'See my reply further down.',
];

/** Running text of at most `length` characters. */
export function sampleText(random: Random, length: number): string {
  let text = pick(random, WORDS);
  for (;;) {
    const next = `${text} ${pick(random, WORDS)}`;
    if (next.length > length) return text;
    text = next;
  }
}

/** One to three remarks. */
export function sampleComment(random: Random): string {
  return Array.from({ length: between(random, 1, 3) }, () => pick(random, REMARKS)).join(' ');
}
