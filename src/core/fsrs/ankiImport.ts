/**
 * RFC-4180 CSV & Anki TSV Flashcard Importer (Zero DOM parsing / pure string state-machine)
 * Supports both T-English 12-column CSV exports and generic 2..10-column Anki decks.
 */
import { lookupCoreLexicon } from '../../data/coreLexicon';
import { wordToIpa } from '../phonetics/ipaScorer';
import type { FsrsCard } from './fsrsEngine';

export interface AnkiImportedCard {
  word: string;
  ipa: string;
  pos: string;
  meaningVi: string;
  meaningEn: string;
  clozeSentence: string;
  translationVi: string;
  nuance: string;
  collocations: string[];
  mnemonic: string;
  deck: string;
  cefr: FsrsCard['cefr'];
}

export interface AnkiImportResult {
  cards: AnkiImportedCard[];
  skippedRows: number;
  format: 't-english-csv' | 'anki-tsv' | 'generic-csv';
}

export function stripHtmlSafely(raw: string): string {
  return raw
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:div|p|li|tr)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDelimitedRfc4180(text: string, delimiter: ',' | '\t' | ';'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function detectDelimiter(lines: string[], explicitSeparator?: string): ',' | '\t' | ';' {
  if (explicitSeparator) {
    const sep = explicitSeparator.toLowerCase();
    if (sep === 'tab' || sep === '\t') return '\t';
    if (sep === 'semicolon' || sep === ';') return ';';
    if (sep === 'comma' || sep === ',') return ',';
  }
  const sample = lines.slice(0, 5);
  let tabScore = 0;
  let commaScore = 0;
  let semiScore = 0;
  for (const line of sample) {
    tabScore += (line.match(/\t/g) ?? []).length;
    commaScore += (line.match(/,/g) ?? []).length;
    semiScore += (line.match(/;/g) ?? []).length;
  }
  if (tabScore >= commaScore && tabScore > 0) return '\t';
  if (commaScore >= semiScore && commaScore > 0) return ',';
  if (semiScore > 0) return ';';
  return '\t';
}

function normalizeCefr(raw?: string): FsrsCard['cefr'] {
  const up = (raw ?? '').trim().toUpperCase();
  if (up === 'A1' || up === 'A2' || up === 'B1' || up === 'B2' || up === 'C1' || up === 'C2') {
    return up;
  }
  return 'B2';
}

function ensureCloze(word: string, rawSentence?: string): string {
  const clean = (rawSentence ?? '').trim();
  if (!clean) return `We should use {{${word}}} naturally in real contexts.`;
  if (clean.includes('{{') && clean.includes('}}')) return clean;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${escaped}\\b`, 'i');
  return re.test(clean) ? clean.replace(re, `{{${word}}}`) : `${clean} ({{${word}}})`;
}

export function parseAnkiCsvOrTsv(
  rawText: string,
  defaultDeck = 'Anki Imported Deck'
): AnkiImportResult {
  const withoutBom = rawText.replace(/^\uFEFF/, '');
  const rawLines = withoutBom.split(/\r?\n/);

  let explicitSeparator: string | undefined;
  let inHeaderComments = true;
  const bodyLines: string[] = [];
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (bodyLines.length > 0) bodyLines.push('');
      continue;
    }
    if (inHeaderComments && trimmed.startsWith('#')) {
      const sepMatch = trimmed.match(/^#separator\s*:\s*(.+)$/i);
      if (sepMatch) explicitSeparator = sepMatch[1].trim();
      continue;
    }
    inHeaderComments = false;
    bodyLines.push(line);
  }

  if (bodyLines.length === 0) {
    return { cards: [], skippedRows: 0, format: 'generic-csv' };
  }
  const cleanedText = bodyLines.join('\n');

  const delimiter = detectDelimiter(bodyLines, explicitSeparator);
  const rows = parseDelimitedRfc4180(cleanedText, delimiter).filter((r) =>
    r.some((cell) => cell.trim().length > 0)
  );
  if (rows.length === 0) {
    return { cards: [], skippedRows: 0, format: delimiter === '\t' ? 'anki-tsv' : 'generic-csv' };
  }

  const headerLower = rows[0].map((c) => stripHtmlSafely(c).toLowerCase());
  const isTEnglishHeader =
    headerLower.length >= 4 &&
    headerLower[0] === 'word' &&
    (headerLower.includes('meaning_vi') || headerLower.includes('cloze'));
  const isGenericHeader =
    !isTEnglishHeader &&
    headerLower.length >= 2 &&
    ['word', 'front', 'term', 'english', 'expression'].includes(headerLower[0]) &&
    ['meaning', 'back', 'definition', 'vietnamese', 'meaning_vi', 'translation'].some((k) =>
      headerLower[1].includes(k)
    );

  const format: AnkiImportResult['format'] = isTEnglishHeader
    ? 't-english-csv'
    : delimiter === '\t'
      ? 'anki-tsv'
      : 'generic-csv';

  const dataRows = isTEnglishHeader || isGenericHeader ? rows.slice(1) : rows;
  const seen = new Set<string>();
  const cards: AnkiImportedCard[] = [];
  let skippedRows = 0;

  for (const rawRow of dataRows) {
    const cols = rawRow.map((c) => stripHtmlSafely(c));
    const word = (cols[0] ?? '').trim();
    if (!word || word.length > 100) {
      skippedRows += 1;
      continue;
    }
    const key = word.toLowerCase();
    if (seen.has(key)) {
      skippedRows += 1;
      continue;
    }
    seen.add(key);

    const lex = lookupCoreLexicon(key);

    if (isTEnglishHeader) {
      const idx = (name: string, fallbackIdx: number) => {
        const found = headerLower.indexOf(name);
        return found >= 0 ? cols[found] ?? '' : cols[fallbackIdx] ?? '';
      };
      const ipa = idx('ipa', 1) || lex?.ipa || `/${wordToIpa(word)}/`;
      const pos = idx('pos', 2) || lex?.pos || 'vocab';
      const meaningVi = idx('meaning_vi', 3) || lex?.meaningVi || `Từ nhập từ Anki (${word})`;
      const meaningEn = idx('meaning_en', 4) || lex?.meaningEn || `Imported Anki vocabulary: ${word}`;
      const clozeSentence = ensureCloze(word, idx('cloze', 5));
      const collRaw = idx('collocations', 6);
      const collocations = collRaw
        ? collRaw.split(/[;|]/).map((s) => s.trim()).filter(Boolean)
        : lex
          ? [lex.collocation]
          : [`${word} in context`];
      const mnemonic =
        idx('mnemonic', 7) ||
        `Gắn "${word}" với ngữ cảnh: ${clozeSentence.replace(/\{\{|\}\}/g, '')}`;
      const deck = idx('deck', 8) || defaultDeck;
      const cefr = normalizeCefr(idx('cefr', 9));
      const translationVi = idx('translation_vi', 10) || meaningVi;
      const nuance = idx('nuance', 11) || 'Thẻ được nhập từ bộ Anki CSV.';

      cards.push({
        word,
        ipa,
        pos,
        meaningVi,
        meaningEn,
        clozeSentence,
        translationVi,
        nuance,
        collocations,
        mnemonic,
        deck,
        cefr,
      });
    } else {
      // Generic 2..10 column Anki TSV/CSV:
      // Col0=Front/Word, Col1=Back/Meaning, Col2=Example or IPA, Col3=IPA or Example, Col4=Deck, Col5=CEFR
      const col1 = cols[1] ?? '';
      const col2 = cols[2] ?? '';
      const col3 = cols[3] ?? '';
      const col4 = cols[4] ?? '';
      const col5 = cols[5] ?? '';

      const looksLikeIpa = (s: string) => /^\/.+\/$/.test(s) || /[əɪʊæʌɑɔɜʃʒθðŋˈˌ]/.test(s);
      let ipa = '';
      let example = '';
      if (looksLikeIpa(col2)) {
        ipa = col2.startsWith('/') ? col2 : `/${col2}/`;
        example = col3;
      } else if (looksLikeIpa(col3)) {
        example = col2;
        ipa = col3.startsWith('/') ? col3 : `/${col3}/`;
      } else {
        example = col2;
        ipa = lex?.ipa || `/${wordToIpa(word)}/`;
      }

      const meaningVi = col1 || lex?.meaningVi || `Từ nhập từ Anki (${word})`;
      const clozeSentence = ensureCloze(word, example);
      const deck = col4 && !/^(A1|A2|B1|B2|C1|C2)$/i.test(col4) ? col4 : defaultDeck;
      const cefr = normalizeCefr(/^(A1|A2|B1|B2|C1|C2)$/i.test(col4) ? col4 : col5);

      cards.push({
        word,
        ipa,
        pos: lex?.pos ?? 'vocab',
        meaningVi,
        meaningEn: lex?.meaningEn ?? `Imported from Anki: ${word}`,
        clozeSentence,
        translationVi: meaningVi,
        nuance: 'Thẻ được nhập từ Anki TSV/CSV.',
        collocations: lex ? [lex.collocation] : [`${word} in context`],
        mnemonic: `Gắn "${word}" với ngữ cảnh: ${clozeSentence.replace(/\{\{|\}\}/g, '')}`,
        deck,
        cefr,
      });
    }
  }

  return { cards, skippedRows, format };
}
