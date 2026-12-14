export interface EmailFormatContext {
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  companyName?: string;
  founders?: string;
}

const STANDALONE_EMAIL_LINE_RE =
  /^(?:email\s*:\s*)?[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/i;

const PHONE_LINE_RE =
  /(?:\+?\d[\d\s().-]{7,18}\d)/;

/**
 * Extract the first phone number found in raw resume text if `resume.phone` is missing.
 * Supports US, Indian (+91 98765 43210, +91-9876543210, 9876543210), and international formats.
 */
export function extractPhoneFromText(text?: string): string {
  if (!text) return '';
  const matches = text.matchAll(
    /(?:^|[^\w+(])((?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?)?\d[\d\s.-]{5,14}\d)(?=$|[^\w])/g
  );
  for (const match of matches) {
    const candidate = (match[1] || '').trim();
    if (!candidate) continue;
    // Guard against date ranges like "2020 - 2024" or "01/2020 - 05/2024"
    if (/^(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}$/.test(candidate)) continue;
    // Reject strings with too many dashes/dots like UUIDs or dates
    if ((candidate.match(/[-.]/g) || []).length > 3) continue;
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) {
      return candidate;
    }
  }
  return '';
}

const ABBREVIATIONS = new Set([
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'sr.',
  'jr.',
  'inc.',
  'ltd.',
  'llc.',
  'co.',
  'corp.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'u.s.',
  'u.k.',
  'st.',
  'no.',
  'fig.',
  'est.',
  'approx.',
]);

const GREETING_START_RE = /^(?:Hi|Hey|Hello|Dear|Greetings)\b/i;
const STANDALONE_GREETING_RE =
  /^(?:Hi|Hey|Hello|Dear|Greetings)\s+[^\n]{1,90}[,:!]$/i;

const SIGN_OFF_PHRASES = [
  'Best regards',
  'Warm regards',
  'Kind regards',
  'Thanks & regards',
  'Thanks and regards',
  'With regards',
  'Best wishes',
  'Many thanks',
  'Sincerely',
  'Warmly',
  'Cheers',
  'Regards',
  'Thank you',
  'Thanks',
  'Best',
];

const SIGN_OFF_LINE_RE = new RegExp(
  `^(?:${SIGN_OFF_PHRASES.join('|')})[,!]?$`,
  'i'
);

/**
 * Strip markdown formatting artifacts, raw HTML tags, and escaped newline noise
 * from any generated subject line.
 */
export function sanitizeEmailSubject(rawSubject: string): string {
  if (!rawSubject) return '';
  return rawSubject
    .replace(/\\n/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^subject\s*:\s*/i, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split a long prose paragraph into clean sentences without breaking on
 * decimals, URLs, emails, `.js` frameworks, or standard abbreviations.
 */
function splitIntoSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  let current = '';
  const tokens = paragraph.split(/\s+/);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const nextToken = tokens[i + 1];
    current = current ? `${current} ${token}` : token;

    const endsSentencePunct = /[.!?]["'”’)]*$/.test(token);
    if (!endsSentencePunct) continue;

    const lowerClean = token.replace(/["'”’)]+$/g, '').toLowerCase();
    // Skip common abbreviations, single-letter initials (e.g., "A."), and filenames/domains
    if (
      ABBREVIATIONS.has(lowerClean) ||
      /^[a-z]\.$/.test(lowerClean) ||
      /\.[a-z0-9]{2,}\.[a-z]{2,}$/i.test(lowerClean)
    ) {
      continue;
    }

    // Only split if there is a next token that starts a new sentence
    if (nextToken && /^[A-Z0-9"“‘(\[]/.test(nextToken)) {
      sentences.push(current.trim());
      current = '';
    }
  }

  if (current.trim()) {
    sentences.push(current.trim());
  }

  return sentences;
}

/**
 * Remove all Markdown syntax and stray formatting artifacts while keeping
 * genuine natural text, URLs, emails, and snake_case identifiers intact.
 */
function stripMarkdownArtifacts(input: string): string {
  let text = input
    // Unescape literal newline/tab sequences from JSON outputs
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Remove fenced code block wrappers while preserving inner content
  text = text.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1');

  // Convert basic HTML breaks/paragraphs if any leaked into text, then strip remaining HTML tags
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<\/?(?:p|div|strong|b|em|i|u|ul|ol|li|span|h[1-6])[^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  // Convert Markdown links [Label](https://url) -> Label (https://url) or just Label if identical
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, url: string) => {
      const cleanLabel = label.trim();
      const cleanUrl = url.trim().replace(/^mailto:/i, '');
      if (
        cleanLabel.toLowerCase() === cleanUrl.toLowerCase() ||
        cleanUrl.toLowerCase().includes(cleanLabel.toLowerCase())
      ) {
        return cleanUrl;
      }
      return `${cleanLabel} (${cleanUrl})`;
    }
  );

  // Strip Markdown headings, blockquotes, and horizontal rules
  text = text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '');

  // Strip bold, italic, strikethrough, and inline code markers
  text = text
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+?)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\n]+?)_(?=[^\w_]|$)/g, '$1$2')
    // Remove escaped markdown characters like \* or \_
    .replace(/\\([*_`#\[\]])/g, '$1')
    // Clean any lingering stray double asterisks
    .replace(/\*\*/g, '');

  // Strip an accidental leading "Subject: ..." line from the body
  text = text.replace(/^\s*Subject\s*:[^\n]*\n+/i, '');

  return text.trim();
}

/**
 * Replace accidental LLM placeholder brackets (e.g. [Your Name], [Candidate Email])
 * when context is available.
 */
function resolvePlaceholders(text: string, ctx?: EmailFormatContext): string {
  if (!ctx) return text;
  let result = text;
  if (ctx.candidateName) {
    result = result.replace(
      /\[(?:Your Name|Candidate Name|My Name|Full Name)\]/gi,
      ctx.candidateName
    );
  }
  if (ctx.candidateEmail) {
    result = result.replace(
      /\[(?:Your Email|Candidate Email|Email Address|My Email)\]/gi,
      ctx.candidateEmail
    );
  }
  if (ctx.candidatePhone) {
    result = result.replace(
      /\[(?:Your Phone|Phone Number|Candidate Phone|Contact Number|Mobile Number|Phone)\]/gi,
      ctx.candidatePhone
    );
  }
  if (ctx.companyName) {
    result = result.replace(/\[Company Name\]/gi, ctx.companyName);
  }
  if (ctx.founders) {
    result = result.replace(
      /\[(?:Founder(?:'s)? Name(?:s)?|Founding Team)\]/gi,
      ctx.founders
    );
  }
  return result;
}

/**
 * Format a cold outreach or job application email body so it has:
 * - Zero markdown artifacts (no **, *, _, `, ###, links, code fences, or escaped \n)
 * - Clean standalone greeting followed by a blank line
 * - Crisp, readable paragraphs (splitting walls of text at natural sentence boundaries)
 * - Cleanly normalized bullet lists (if present) with blank line spacing around them
 * - Properly separated multi-line professional sign-off
 */
export function formatEmailBody(
  rawBody: string,
  context?: EmailFormatContext
): string {
  if (!rawBody) return '';

  let text = resolvePlaceholders(stripMarkdownArtifacts(rawBody), context);
  if (!text) return '';

  // 1. Handle inline greeting jammed onto the start of the opening paragraph (within first 2 lines)
  //    Supports multiple names like "Hi Sarah, Alex, and Sam, I recently..."
  const preLines = text.split('\n');
  for (let idx = 0; idx < Math.min(2, preLines.length); idx++) {
    const candidateLine = preLines[idx].trim();
    if (
      GREETING_START_RE.test(candidateLine) &&
      !STANDALONE_GREETING_RE.test(candidateLine)
    ) {
      const inlineGreetingMatch = candidateLine.match(
        /^((?:Hi|Hey|Hello|Dear|Greetings)\s+[^.!?\n]{1,75}?[,!])\s+((?:I(?:'m|’m|'ve|’ve|'d|’d)?\b|My\b|We\b|Hope\b|As\b|Having\b|Following\b|It\b|Congrats|Congratulations|Reaching\b|Thank\b|Your\b|After\b|While\b|With\b|Recently\b|I\s).*)$/i
      );
      if (inlineGreetingMatch) {
        preLines[idx] = `${inlineGreetingMatch[1].trim()}\n\n${inlineGreetingMatch[2].trim()}`;
        break;
      }
    }
  }
  text = preLines.join('\n');

  // 2. Split inline bullet points (e.g. ": • " or ". • " or "; • ") onto their own lines
  text = text
    .replace(/([.:;])\s*[•▪]\s+/g, '$1\n• ')
    .replace(/([.:;])\s+-\s+(?=[A-Z])/g, '$1\n• ');

  // 3. Separate an inline sign-off jammed onto the end of the closing paragraph
  const tailWindowStart = Math.max(0, text.length - 260);
  const headPart = text.slice(0, tailWindowStart);
  let tailPart = text.slice(tailWindowStart);

  // Match unambiguous multi-word sign-offs or standalone short sign-offs near the end
  tailPart = tailPart.replace(
    /([.!?])\s+(Best regards|Warm regards|Kind regards|Thanks & regards|Thanks and regards|With regards|Best wishes|Many thanks|Sincerely|Warmly|Cheers|Regards|Thank you|Best),\s*/i,
    '$1\n\n$2,\n'
  );
  text = headPart + tailPart;

  // 4. Process line-by-line: normalize bullets, split dense walls of text, and split single-line signatures
  const rawLines = text.split('\n');
  const normalizedLines: string[] = [];
  let seenSignOffInPass = false;

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim().replace(/[ \t]{2,}/g, ' ');
    if (!trimmed) {
      normalizedLines.push('');
      continue;
    }

    // Normalize bullet lines (-, *, +, •, ▪, –, —) into clean "• "
    if (/^(?:[-*+•▪–—])\s+/.test(trimmed)) {
      const bulletContent = trimmed.replace(/^(?:[-*+•▪–—])\s+/, '').trim();
      if (bulletContent) {
        normalizedLines.push(`• ${bulletContent}`);
      }
      continue;
    }

    // Track standalone sign-off lines so subsequent signature lines split name | email cleanly
    if (SIGN_OFF_LINE_RE.test(trimmed) && i >= rawLines.length - 6) {
      seenSignOffInPass = true;
      normalizedLines.push(trimmed);
      continue;
    }

    // If inside sign-off block and name + email/link are joined by "|" or space, split cleanly
    if (seenSignOffInPass && trimmed.length <= 120) {
      const sigParts = trimmed
        .split(/\s*\|\s*|\s+(?=[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/)
        .map((p) => p.trim())
        .filter(Boolean);
      normalizedLines.push(...sigParts);
      continue;
    }

    // Handle a sign-off that has the sender's name on the same line (e.g., "Best regards, Jane Doe")
    const signOffWithNameMatch = trimmed.match(
      new RegExp(
        `^((?:${SIGN_OFF_PHRASES.join('|')})[,!])\\s+(.{2,100})$`,
        'i'
      )
    );
    if (signOffWithNameMatch && i >= rawLines.length - 4) {
      seenSignOffInPass = true;
      normalizedLines.push(signOffWithNameMatch[1].trim());
      const sigRest = signOffWithNameMatch[2].trim();
      const sigParts = sigRest
        .split(/\s*\|\s*|\s+(?=[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/)
        .map((p) => p.trim())
        .filter(Boolean);
      normalizedLines.push(...sigParts);
      continue;
    }

    // Break overly long non-bullet paragraphs (> 330 chars) into crisp 2-sentence paragraphs
    if (trimmed.length > 330 && !STANDALONE_GREETING_RE.test(trimmed)) {
      const sentences = splitIntoSentences(trimmed);
      if (sentences.length >= 3) {
        let bucket: string[] = [];
        let bucketLen = 0;

        for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
          const sentence = sentences[sIdx];
          bucket.push(sentence);
          bucketLen += sentence.length;

          const remainingSentences = sentences.length - sIdx - 1;
          const shouldBreak =
            remainingSentences > 0 &&
            (bucket.length >= 2 || bucketLen >= 240) &&
            // Don't leave a tiny orphan fragment unless it's genuinely a standalone CTA sentence
            (remainingSentences >= 1 && (bucketLen >= 180 || bucket.length >= 2));

          if (shouldBreak) {
            normalizedLines.push(bucket.join(' ').trim(), '');
            bucket = [];
            bucketLen = 0;
          }
        }

        if (bucket.length > 0) {
          normalizedLines.push(bucket.join(' ').trim());
        }
        continue;
      }
    }

    normalizedLines.push(trimmed);
  }

  // 5. Rebuild with consistent blank-line paragraph spacing, tight bullet groups, and tight sign-off blocks
  const outputLines: string[] = [];
  let inSignOff = false;
  const signOffStartIndexRef = { index: -1 };

  for (let i = 0; i < normalizedLines.length; i++) {
    const curr = normalizedLines[i];
    const prev =
      outputLines.length > 0 ? outputLines[outputLines.length - 1] : null;

    if (curr === '') {
      if (prev !== '' && prev !== null) {
        outputLines.push('');
      }
      continue;
    }

    const isGreeting = STANDALONE_GREETING_RE.test(curr) && i <= 2;
    const isSignOffLine =
      SIGN_OFF_LINE_RE.test(curr) && i >= normalizedLines.length - 6;
    const isBullet = curr.startsWith('• ');
    const prevWasBullet = prev !== null && prev.startsWith('• ');
    const prevEndsWithColon = prev !== null && prev.endsWith(':');

    if (isSignOffLine) {
      inSignOff = true;
      if (prev !== '' && prev !== null) {
        outputLines.push('');
      }
      signOffStartIndexRef.index = outputLines.length;
      outputLines.push(curr);
      continue;
    }

    // Inside the sign-off block: omit email address lines (phone number is used instead)
    if (inSignOff) {
      if (STANDALONE_EMAIL_LINE_RE.test(curr)) {
        continue;
      }
      // Also strip any inline email address glued onto a signature line
      const withoutEmail = curr
        .replace(
          /\s*(?:\||·|•|-)?\s*(?:email\s*:\s*)?[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\s*/gi,
          ' '
        )
        .replace(/^[\s|·•-]+|[\s|·•-]+$/g, '')
        .trim();
      if (!withoutEmail) continue;
      outputLines.push(withoutEmail);
      continue;
    }

    // Transitioning out of bullets into a regular paragraph -> blank line
    if (!isBullet && prevWasBullet && prev !== '') {
      outputLines.push('');
    }

    // Transitioning into bullets from a regular paragraph -> blank line unless preceded by a colon lead-in
    if (
      isBullet &&
      !prevWasBullet &&
      prev !== null &&
      prev !== '' &&
      !prevEndsWithColon
    ) {
      outputLines.push('');
    }

    // Separate adjacent prose paragraphs with a blank line (keep sign-off lines tight)
    if (
      !inSignOff &&
      !isBullet &&
      !isGreeting &&
      prev !== null &&
      prev !== '' &&
      !prevWasBullet
    ) {
      outputLines.push('');
    }

    outputLines.push(curr);

    if (isGreeting) {
      outputLines.push('');
    }
  }

  // Ensure phone number appears at the end of the sign-off block (instead of email) when available
  const cleanPhone = (context?.candidatePhone || '').trim();
  if (cleanPhone && signOffStartIndexRef.index !== -1) {
    const signOffSlice = outputLines.slice(signOffStartIndexRef.index);
    const hasPhoneAlready = signOffSlice.some((line) =>
      PHONE_LINE_RE.test(line)
    );
    if (!hasPhoneAlready) {
      outputLines.push(cleanPhone);
    }
  }

  return outputLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface FormattedEmailBlock {
  type: 'paragraph' | 'bullets';
  lines: string[];
}

/**
 * Parse a formatted email body into structured paragraph and bullet blocks
 * so both Gmail HTML generation and the React Formatted Preview render identically.
 */
export function parseFormattedEmailBlocks(
  rawBody: string,
  context?: EmailFormatContext
): FormattedEmailBlock[] {
  const cleanText = formatEmailBody(rawBody, context);
  if (!cleanText) return [];

  const rawBlocks = cleanText.split(/\n\n+/);
  const blocks: FormattedEmailBlock[] = [];

  for (const rawBlock of rawBlocks) {
    const lines = rawBlock
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let currentParagraph: string[] = [];
    let currentBullets: string[] = [];

    const flushParagraph = () => {
      if (currentParagraph.length > 0) {
        blocks.push({ type: 'paragraph', lines: currentParagraph });
        currentParagraph = [];
      }
    };

    const flushBullets = () => {
      if (currentBullets.length > 0) {
        blocks.push({ type: 'bullets', lines: currentBullets });
        currentBullets = [];
      }
    };

    for (const line of lines) {
      if (line.startsWith('• ')) {
        flushParagraph();
        currentBullets.push(line.replace(/^•\s*/, '').trim());
      } else {
        flushBullets();
        currentParagraph.push(line);
      }
    }

    flushParagraph();
    flushBullets();
  }

  return blocks;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Convert a formatted email body into clean, native-looking Gmail HTML
 * using structured <p> and <ul><li> elements.
 */
export function formatEmailBodyToHtml(
  rawBody: string,
  context?: EmailFormatContext
): string {
  const blocks = parseFormattedEmailBlocks(rawBody, context);
  const htmlParts: string[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const nextBlock = blocks[i + 1];

    if (block.type === 'bullets') {
      const items = block.lines
        .map(
          (item) =>
            `<li style="margin:0 0 6px 0;line-height:1.6;">${escapeHtml(
              item
            )}</li>`
        )
        .join('');
      htmlParts.push(
        `<ul style="margin:0 0 14px 0;padding-left:20px;">${items}</ul>`
      );
    } else {
      const isColonLeadIn =
        nextBlock?.type === 'bullets' &&
        block.lines[block.lines.length - 1]?.endsWith(':');
      const marginBottom = isColonLeadIn ? '8px' : '14px';
      htmlParts.push(
        `<p style="margin:0 0 ${marginBottom} 0;line-height:1.6;">${block.lines
          .map(escapeHtml)
          .join('<br/>')}</p>`
      );
    }
  }

  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#111827;line-height:1.6;">${htmlParts.join(
    ''
  )}</div>`;
}
