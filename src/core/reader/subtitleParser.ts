/**
 * Real SRT & WebVTT (.srt / .vtt) Subtitle Parser for Immersive Reader v5
 * Extracts clean cue text along with startMs, endMs, and formatted MM:SS timestamps.
 */

export interface SubtitleCue {
  index: number;
  startMs: number;
  endMs: number;
  timestamp: string;
  text: string;
}

function parseTimestampMs(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length < 2 || parts.length > 3) return 0;

  let hours = 0;
  let minutes = 0;
  let secParts = '';
  if (parts.length === 3) {
    hours = Number(parts[0]) || 0;
    minutes = Number(parts[1]) || 0;
    secParts = parts[2];
  } else {
    minutes = Number(parts[0]) || 0;
    secParts = parts[1];
  }

  const [secStr, msStr = '0'] = secParts.split('.');
  const seconds = Number(secStr) || 0;
  const ms = Number(msStr.padEnd(3, '0').slice(0, 3)) || 0;
  return Math.max(0, Math.round(((hours * 3600 + minutes * 60 + seconds) * 1000) + ms));
}

export function formatMsTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]+\}/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSubtitleContent(rawText: string): boolean {
  return /\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}/.test(rawText);
}

export function parseSubtitleText(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  const timeRe = /^(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3})/;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    // Skip WebVTT headers, NOTE comments, and STYLE/REGION blocks
    if (
      lines[0].startsWith('WEBVTT') ||
      lines[0].startsWith('NOTE') ||
      lines[0].startsWith('STYLE') ||
      lines[0].startsWith('REGION')
    ) {
      continue;
    }

    let timeLineIdx = -1;
    for (let i = 0; i < Math.min(2, lines.length); i += 1) {
      if (timeRe.test(lines[i])) {
        timeLineIdx = i;
        break;
      }
    }
    if (timeLineIdx === -1) continue;

    const m = lines[timeLineIdx].match(timeRe);
    if (!m) continue;

    const startMs = parseTimestampMs(m[1]);
    const endMs = Math.max(startMs, parseTimestampMs(m[2]));
    const text = cleanCueText(lines.slice(timeLineIdx + 1).join(' '));
    if (!text) continue;

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs,
      timestamp: formatMsTimestamp(startMs),
      text,
    });
  }

  return cues;
}
