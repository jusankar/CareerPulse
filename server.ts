import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import {
  GoogleGenAI,
  Type,
  ThinkingLevel,
  GenerateContentResponse,
} from '@google/genai';
import {
  formatEmailBody,
  sanitizeEmailSubject,
  extractPhoneFromText,
} from './src/utils/emailFormatter';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Ordered list of free-tier compatible Gemini text models.
// When a model hits quota / rate limits (HTTP 429 RESOURCE_EXHAUSTED), requests automatically
// fail over to the next available free model and place the exhausted model in cooldown.
const FREE_TIER_TEXT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const;

const modelCooldownUntil = new Map<string, number>();
const researchResultCache = new Map<string, { expiresAt: number; payload: any }>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isQuotaOrRateLimitError(err: any): boolean {
  const status = err?.status ?? err?.code ?? err?.error?.code;
  if (status === 429 || status === 503) return true;
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('resource_exhausted') ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('rate-limit') ||
    msg.includes('too many requests') ||
    msg.includes('overloaded') ||
    msg.includes('unavailable')
  );
}

function isToolUnsupportedError(err: any): boolean {
  const status = err?.status ?? err?.code ?? err?.error?.code;
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 400 &&
    (msg.includes('tool') ||
      msg.includes('urlcontext') ||
      msg.includes('url_context') ||
      msg.includes('googlesearch') ||
      msg.includes('not supported') ||
      msg.includes('thinking'))
  );
}

function parseRetryDelayMs(err: any): number | null {
  const msg = String(err?.message || '');
  const secMatch = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (secMatch) {
    return Number(secMatch[1]) * 1000;
  }
  const minSecMatch = msg.match(/retry in\s+(?:(\d+)m)?([\d.]+)s/i);
  if (minSecMatch) {
    const mins = Number(minSecMatch[1] || 0);
    const secs = Number(minSecMatch[2] || 0);
    return Math.round((mins * 60 + secs) * 1000);
  }
  return null;
}

function parseCooldownMs(err: any): number {
  const msg = String(err?.message || '');
  const delayMs = parseRetryDelayMs(err);
  if (delayMs !== null) {
    return Math.min(Math.max(delayMs, 15_000), 10 * 60 * 1000);
  }
  if (/per\s*day|PerDay|GenerateRequestsPerDay/i.test(msg)) {
    return 5 * 60 * 1000; // 5-minute cooldown before re-checking daily reset
  }
  return 60 * 1000;
}

function buildConfigForModel(
  model: string,
  baseConfig?: Record<string, any>
): Record<string, any> | undefined {
  if (!baseConfig) return undefined;
  const cfg = { ...baseConfig };
  // gemini-3.5-flash-lite defaults to MINIMAL thinking; omit thinkingConfig to minimize token quota
  if (model === 'gemini-3.5-flash-lite' && 'thinkingConfig' in cfg) {
    delete cfg.thinkingConfig;
  }
  return cfg;
}

async function generateContentWithFallback(params: {
  contents: any;
  config?: Record<string, any>;
}): Promise<{ response: GenerateContentResponse; modelUsed: string }> {
  const now = Date.now();
  const available = FREE_TIER_TEXT_MODELS.filter(
    (m) => (modelCooldownUntil.get(m) ?? 0) <= now
  );
  const coolingDown = FREE_TIER_TEXT_MODELS.filter(
    (m) => (modelCooldownUntil.get(m) ?? 0) > now
  ).sort(
    (a, b) =>
      (modelCooldownUntil.get(a) ?? 0) - (modelCooldownUntil.get(b) ?? 0)
  );

  const orderedModels = [...available, ...coolingDown];
  let shortestRetrySec = 60;

  for (const model of orderedModels) {
    const modelConfig = buildConfigForModel(model, params.config);
    try {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: modelConfig,
      });
      modelCooldownUntil.delete(model);
      return { response, modelUsed: model };
    } catch (err: any) {
      if (modelConfig?.tools && isToolUnsupportedError(err)) {
        try {
          const fallbackConfig = buildConfigForModel(model, {
            ...modelConfig,
            tools: [{ googleSearch: {} }],
          });
          const response = await ai.models.generateContent({
            model,
            contents: params.contents,
            config: fallbackConfig,
          });
          modelCooldownUntil.delete(model);
          return { response, modelUsed: model };
        } catch (retryErr: any) {
          if (!isQuotaOrRateLimitError(retryErr)) {
            throw retryErr;
          }
          err = retryErr;
        }
      }

      if (isQuotaOrRateLimitError(err)) {
        // If it's a brief per-minute burst delay (<= 15s), wait and retry once on the same model
        const retryMs = parseRetryDelayMs(err);
        if (retryMs !== null && retryMs > 0 && retryMs <= 15_000) {
          await sleep(retryMs + 500);
          try {
            const response = await ai.models.generateContent({
              model,
              contents: params.contents,
              config: modelConfig,
            });
            modelCooldownUntil.delete(model);
            return { response, modelUsed: model };
          } catch (retryErr: any) {
            err = retryErr;
            if (!isQuotaOrRateLimitError(err)) {
              throw err;
            }
          }
        }

        const cooldownMs = parseCooldownMs(err);
        shortestRetrySec = Math.min(
          shortestRetrySec,
          Math.max(15, Math.ceil(cooldownMs / 1000))
        );
        modelCooldownUntil.set(model, Date.now() + cooldownMs);
        console.warn(
          `[Gemini Failover] Model "${model}" hit quota/rate limit (cooldown ${Math.round(
            cooldownMs / 1000
          )}s). Trying next free model...`
        );
        continue;
      }

      throw err;
    }
  }

  const exhaustedError: any = new Error(
    `All free-tier Gemini models (${FREE_TIER_TEXT_MODELS.join(
      ', '
    )}) have reached their current quota limits. Please wait a few minutes and try again, or select a billing-enabled API key in Settings > Secrets to increase your quota.`
  );
  exhaustedError.status = 429;
  exhaustedError.retryAfterSeconds = shortestRetrySec;
  throw exhaustedError;
}

const app = express();
app.use(express.json({ limit: '25mb' }));

// Helper to normalize URL
function normalizeUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  let url = rawUrl.trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = 'https://' + url;
  }
  return url.replace(/\/+$/, '');
}

// Helper to strip HTML tags and extract readable text + links from raw HTML
function extractTextAndLinks(
  html: string,
  baseUrl: string
): { text: string; discoveredLinks: string[]; jobApplyLinks: string[] } {
  const discoveredLinks: string[] = [];
  const jobApplyLinks: string[] = [];
  const linkRegex = /<a\s+(?:[^>]*?\s+)?href=["']([^"']*)["'][^>]*>(.*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const href = match[1]?.trim() || '';
    const linkText = (match[2] || '')
      .replace(/<[^>]+>/g, '')
      .trim()
      .toLowerCase();
    if (!href || href.startsWith('#') || href.startsWith('tel:')) continue;

    if (
      href.startsWith('mailto:') ||
      href.includes('ashbyhq.com') ||
      href.includes('greenhouse.io') ||
      href.includes('lever.co') ||
      href.includes('workatastartup.com') ||
      href.includes('workable.com') ||
      href.includes('bamboohr.com') ||
      href.toLowerCase().includes('/careers/') ||
      href.toLowerCase().includes('/jobs/') ||
      linkText.includes('apply')
    ) {
      try {
        const resolved = href.startsWith('mailto:')
          ? href
          : new URL(href, baseUrl).href;
        if (!jobApplyLinks.includes(resolved)) {
          jobApplyLinks.push(resolved);
        }
      } catch {
        // Ignore invalid URLs
      }
    }

    if (
      !href.startsWith('mailto:') &&
      (href.toLowerCase().includes('about') ||
        href.toLowerCase().includes('career') ||
        href.toLowerCase().includes('job') ||
        href.toLowerCase().includes('join') ||
        href.toLowerCase().includes('work-with-us') ||
        href.toLowerCase().includes('team') ||
        linkText.includes('about') ||
        linkText.includes('career') ||
        linkText.includes('job') ||
        linkText.includes('hiring') ||
        linkText.includes('join us'))
    ) {
      try {
        const resolved = new URL(href, baseUrl).href;
        if (!discoveredLinks.includes(resolved)) {
          discoveredLinks.push(resolved);
        }
      } catch {
        // Ignore invalid URLs
      }
    }
  }

  const cleaned = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

  return {
    text: cleaned.slice(0, 8000),
    discoveredLinks: discoveredLinks.slice(0, 6),
    jobApplyLinks: jobApplyLinks.slice(0, 12),
  };
}

// Fetch a single page safely with timeout
async function fetchPageSafe(url: string): Promise<{
  url: string;
  status: number;
  text: string;
  discoveredLinks: string[];
  jobApplyLinks: string[];
} | null> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5500);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CareerPulseResearch/1.0)',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    clearTimeout(timeoutId);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (
      !contentType.includes('text/html') &&
      !contentType.includes('text/plain')
    ) {
      return null;
    }
    const html = await res.text();
    const { text, discoveredLinks, jobApplyLinks } = extractTextAndLinks(
      html,
      url
    );
    if (text.length < 60) return null;
    return { url, status: res.status, text, discoveredLinks, jobApplyLinks };
  } catch {
    return null;
  }
}

// Crawl homepage, about page, and careers page
async function crawlCompanyWebsite(website: string) {
  const baseUrl = normalizeUrl(website);
  if (!baseUrl) {
    return { crawledPages: [], combinedText: '', discoveredApplyLinks: [] };
  }

  const visited = new Set<string>();
  const crawledPages: { url: string; label: string; snippet: string }[] = [];
  const discoveredApplyLinks: string[] = [];
  let combinedText = '';

  // 1. Fetch homepage
  visited.add(baseUrl);
  const homeResult = await fetchPageSafe(baseUrl);
  const candidateUrls: { url: string; label: string }[] = [];

  if (homeResult) {
    crawledPages.push({
      url: homeResult.url,
      label: 'Homepage',
      snippet:
        homeResult.text.slice(0, 260) +
        (homeResult.text.length > 260 ? '...' : ''),
    });
    combinedText += `\n--- [Homepage: ${homeResult.url}] ---\n${homeResult.text.slice(0, 4500)}\n`;
    homeResult.jobApplyLinks.forEach((l) => {
      if (!discoveredApplyLinks.includes(l)) discoveredApplyLinks.push(l);
    });

    for (const link of homeResult.discoveredLinks) {
      if (!visited.has(link)) {
        const lower = link.toLowerCase();
        const isCareer =
          lower.includes('career') ||
          lower.includes('job') ||
          lower.includes('join') ||
          lower.includes('hiring') ||
          lower.includes('work');
        candidateUrls.push({
          url: link,
          label: isCareer ? 'Careers Page' : 'About Page',
        });
      }
    }
  }

  // Add standard probe paths if not already discovered
  const standardPaths = [
    { path: '/about', label: 'About Page' },
    { path: '/about-us', label: 'About Page' },
    { path: '/company', label: 'About Page' },
    { path: '/careers', label: 'Careers Page' },
    { path: '/jobs', label: 'Careers Page' },
  ];

  for (const sp of standardPaths) {
    const fullUrl = `${baseUrl}${sp.path}`;
    if (!visited.has(fullUrl) && !candidateUrls.some((c) => c.url === fullUrl)) {
      candidateUrls.push({ url: fullUrl, label: sp.label });
    }
  }

  // Fetch up to 5 candidate URLs in parallel
  const targets = candidateUrls.slice(0, 5);
  targets.forEach((t) => visited.add(t.url));

  const subResults = await Promise.all(targets.map((t) => fetchPageSafe(t.url)));
  subResults.forEach((res, idx) => {
    if (res) {
      const label = targets[idx].label;
      crawledPages.push({
        url: res.url,
        label,
        snippet:
          res.text.slice(0, 260) + (res.text.length > 260 ? '...' : ''),
      });
      combinedText += `\n--- [${label}: ${res.url}] ---\n${res.text.slice(0, 4000)}\n`;
      res.jobApplyLinks.forEach((l) => {
        if (!discoveredApplyLinks.includes(l)) discoveredApplyLinks.push(l);
      });
    }
  });

  if (discoveredApplyLinks.length > 0) {
    combinedText += `\n--- [Discovered Career & Application Links] ---\n${discoveredApplyLinks.join('\n')}\n`;
  }

  return { crawledPages, combinedText, discoveredApplyLinks };
}

// POST /api/parse-resume
// Parses uploaded PDF, DOCX, image, or text resume into structured profile + clean text
app.post('/api/parse-resume', async (req, res) => {
  try {
    const { base64Data, mimeType, rawText } = req.body;

    if (!base64Data && !rawText) {
      return res
        .status(400)
        .json({ error: 'Please provide either a resume file or resume text.' });
    }

    const parts: any[] = [];
    if (base64Data && mimeType) {
      parts.push({
        inlineData: {
          mimeType,
          data: base64Data,
        },
      });
    }
    if (rawText) {
      parts.push({ text: `Resume Text:\n${rawText}` });
    }

    parts.push({
      text: `Extract the candidate's full resume details cleanly. Return JSON with:
- candidateName: full name of the candidate
- headline: concise professional headline (e.g. "Senior Full-Stack Engineer & AI Systems Architect")
- email: candidate email if present
- phone: candidate phone number if present
- linkedinUrl: LinkedIn URL if present
- portfolioUrl: GitHub or portfolio URL if present
- skills: array of key technical and domain skills
- experienceSummary: 2-3 sentence summary of key achievements and domain expertise
- fullExtractedText: comprehensive clean text representation of the entire resume`,
    });

    const { response } = await generateContentWithFallback({
      contents: { parts },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            candidateName: { type: Type.STRING },
            headline: { type: Type.STRING },
            email: { type: Type.STRING },
            phone: { type: Type.STRING },
            linkedinUrl: { type: Type.STRING },
            portfolioUrl: { type: Type.STRING },
            skills: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            experienceSummary: { type: Type.STRING },
            fullExtractedText: { type: Type.STRING },
          },
          required: [
            'candidateName',
            'headline',
            'skills',
            'experienceSummary',
            'fullExtractedText',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    return res.json(parsed);
  } catch (error: any) {
    const status = error?.status === 429 ? 429 : 500;
    if (status === 429) {
      console.warn('Resume parse quota notice:', error?.message);
    } else {
      console.error('Resume parse error:', error?.message || error);
    }
    return res.status(status).json({
      error: error?.message || 'Failed to parse resume with Gemini API.',
      retryAfterSeconds: error?.retryAfterSeconds,
    });
  }
});

// POST /api/research-and-draft
// Steps 3, 4, 5: Visit About page & Careers page, check openings (and optional Target Title/Internship) against resume, find job application links, and write tailored email
app.post('/api/research-and-draft', async (req, res) => {
  try {
    const {
      company,
      resume,
      senderEmail,
      targetRoleTitle,
      minimalProjectDescription,
    } = req.body;
    if (!company || !resume) {
      return res
        .status(400)
        .json({ error: 'Company details and resume are required.' });
    }

    const cleanTargetRole = (targetRoleTitle || '').trim();
    const useMinimalProjects = Boolean(minimalProjectDescription);
    const effectiveSenderEmail = (senderEmail || resume.email || '').trim();
    const effectiveCandidatePhone = (
      resume.phone ||
      extractPhoneFromText(resume.fullExtractedText) ||
      ''
    ).trim();

    const cacheKey = JSON.stringify({
      company: company.company || '',
      website: company.website || '',
      role: cleanTargetRole,
      minimal: useMinimalProjects,
      candidate: resume.candidateName || '',
      skills: (resume.skills || []).slice(0, 10),
      phone: effectiveCandidatePhone,
    });
    const cached = researchResultCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json({
        ...cached.payload,
        researchedAt: new Date().toISOString(),
      });
    }

    // Step 1: Live crawl of the company's website, About page, and Careers page
    const { crawledPages, combinedText, discoveredApplyLinks } =
      await crawlCompanyWebsite(company.website || '');

    // Step 2: Use Gemini with Google Search + URL Context only when live HTTP crawl returned little text
    const roleInstruction = cleanTargetRole
      ? `IMPORTANT — TARGET ROLE / TITLE FILTER: The candidate is specifically looking for "${cleanTargetRole}" opportunities (for example, if "${cleanTargetRole}" is "Internship", specifically search ${company.company}'s website, career page, and job boards for any "${cleanTargetRole}" or intern openings and match them with the candidate's resume).`
      : `Inspect all open engineering, product, or domain-relevant roles on their Careers / Jobs page that match the candidate's resume.`;

    const researchPrompt = `You are an elite technical recruiter and startup analyst researching a company for a candidate outreach and job application campaign.

Company Spreadsheet Details:
- Company Name: ${company.company || 'Unknown'}
- Founders: ${company.founders || 'Not specified'}
- Contact Email ID: ${company.emailId || 'Not specified'}
- Sector: ${company.sector || 'Not specified'}
- Sub-sector: ${company.subSector || 'Not specified'}
- Founded: ${company.founded || 'Not specified'}
- YC Batch: ${company.ycBatch || 'Not specified'}
- Funding / Stage: ${company.fundingStage || 'Not specified'}
- Company Status: ${company.companyStatus || 'Active'}
- Website: ${company.website || 'Not specified'}
- Source: ${company.source || 'Not specified'}

Target Role / Title Preference: ${cleanTargetRole ? `"${cleanTargetRole}"` : 'Any role matching resume'}

Live Crawled Website Content (About & Careers Pages):
${
  combinedText
    ? combinedText.slice(0, 12000)
    : 'Direct HTTP crawl returned limited HTML; use Google Search and URL context to inspect their website, about page, and career page.'
}

Candidate Resume Profile:
- Name: ${resume.candidateName || 'Candidate'}
- Headline: ${resume.headline || ''}
- Skills: ${(resume.skills || []).join(', ')}
- Experience Summary: ${resume.experienceSummary || ''}
- Full Resume:
${(resume.fullExtractedText || '').slice(0, 6000)}

Task Instructions:
1. Thoroughly understand what ${company.company} does from their About page, website (${company.website}), and recent news (their core product, technical architecture, target customers, and current stage needs).
2. ${roleInstruction}
3. For every matching open role found, identify the exact direct job posting / application URL (or careers portal URL) and any hiring/recruiting email address so the candidate can apply directly.
4. Provide a detailed research summary including:
   - What the company does and what problems they solve
   - Any open career roles found (specifically checking for "${cleanTargetRole || 'matching roles'}"), their direct application URLs, and how they match the candidate's resume
   - Specific technical or domain areas where the candidate's experience directly aligns with the company's product and needs.`;

    let searchResearchNotes = '';
    const groundingUrls: { uri: string; title: string }[] = [];
    const hasUsableWebsiteCrawl = combinedText.length >= 300;

    if (hasUsableWebsiteCrawl) {
      // Save free-tier API quota by synthesizing directly in 1 Gemini call when website HTML was crawled
      searchResearchNotes = combinedText.slice(0, 14000);
    } else {
      try {
        const { response: searchResponse } = await generateContentWithFallback({
          contents: researchPrompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            tools: [{ googleSearch: {} }, { urlContext: {} }],
          },
        });
        searchResearchNotes = searchResponse.text || '';
        const chunks =
          searchResponse.candidates?.[0]?.groundingMetadata?.groundingChunks ||
          [];
        for (const chunk of chunks) {
          if (
            chunk.web?.uri &&
            !groundingUrls.some((g) => g.uri === chunk.web!.uri)
          ) {
            groundingUrls.push({
              uri: chunk.web.uri,
              title: chunk.web.title || chunk.web.uri,
            });
          }
        }
      } catch (searchErr: any) {
        console.warn(
          'Grounding search fallback to direct synthesis:',
          searchErr?.message || searchErr
        );
        searchResearchNotes =
          combinedText ||
          `Company ${company.company} in ${company.sector} (${company.subSector}). Website: ${company.website}.`;
      }
    }

    const fallbackCareersUrl =
      crawledPages.find((p) => p.label === 'Careers Page')?.url ||
      discoveredApplyLinks[0] ||
      (company.website ? `${normalizeUrl(company.website)}/careers` : '');

    // Step 3: Synthesize structured output with tailored email subject, body, and job application packages
    const synthesisPrompt = `Based on the live website crawl and deep research below, produce the final structured analysis, matching job application details, and outreach email for ${company.company}.

Company Details:
- Company: ${company.company}
- Founders: ${company.founders}
- Email ID: ${company.emailId}
- Sector / Sub-sector: ${company.sector} / ${company.subSector}
- Founded: ${company.founded} | YC Batch: ${company.ycBatch} | Stage: ${company.fundingStage}
- Website: ${company.website}
- Discovered Career / Apply Links: ${discoveredApplyLinks.join(', ') || fallbackCareersUrl}
- Grounding Web URLs: ${groundingUrls.map((g) => g.uri).join(', ')}

Optional Target Role / Title Requested by Candidate: ${cleanTargetRole ? `"${cleanTargetRole}"` : 'None specified (match any suitable role)'}

Research Findings (About Page & Careers Page):
${searchResearchNotes}

Candidate Resume:
- Name: ${resume.candidateName}
- Phone Number: ${effectiveCandidatePhone || 'Use phone number from resume text if listed'}
- Headline: ${resume.headline}
- Skills: ${(resume.skills || []).join(', ')}
- Resume Filename Attached: ${resume.fileName || 'Resume.pdf'}
- Full Resume Details:
${(resume.fullExtractedText || '').slice(0, 6000)}

Email & Application Rules (CRITICAL):
1. Address the founders (${company.founders || 'the founding team'}) by name if listed.
2. In \`aboutSummary\`, clearly state what the company does based on their About page and product offering.
3. In \`careersAnalysis\`, state what was found on their Career page${cleanTargetRole ? ` (specifically addressing whether any "${cleanTargetRole}" openings exist)` : ''} and list any matching open roles in \`matchedOpenings\`.
4. For each role in \`matchedOpenings\`, provide:
   - \`title\`: exact job title
   - \`locationOrType\`: location or remote/hybrid info
   - \`matchReason\`: why the candidate's resume matches this role
   - \`applyUrl\`: direct application URL for this job (use a discovered career/job board link or ${fallbackCareersUrl})
   - \`applicationEmail\`: hiring or founder email to send an email application (${company.emailId || ''})
   - \`tailoredCoverNote\`: a ready-to-paste, properly formatted multi-paragraph application cover note specifically for this job application.
5. Set \`matchStatus\` to:
   - "MATCH_FOUND" if there is at least one active job opening on their career page that matches the candidate's resume${cleanTargetRole ? ` and target title ("${cleanTargetRole}")` : ''}.
   - "NO_OPENING_ALIGNMENT_PITCH" if there are no matching open roles${cleanTargetRole ? ` for "${cleanTargetRole}"` : ''} (or no public openings listed).
6. If \`matchStatus\` is "MATCH_FOUND":
   - Write a compelling \`emailSubject\` applying for the matching role${cleanTargetRole ? ` (${cleanTargetRole})` : ''} at ${company.company}.
   - Write an \`emailBody\` that references their product/mission, applies directly for the matching role found on their career page, maps concrete achievements from the candidate's resume to their requirements, and explicitly notes that the candidate's original resume is attached for their review.
7. If \`matchStatus\` is "NO_OPENING_ALIGNMENT_PITCH" (No career page match):
   - Write a strong, high-conversion \`emailSubject\` tailored to ${company.company}'s product domain${cleanTargetRole ? `, expressing interest in a ${cleanTargetRole} opportunity,` : ''} and the candidate's expertise.
   - Write an \`emailBody\` that thoughtfully reflects ${company.company}'s profile (sector: ${company.sector}, sub-sector: ${company.subSector}, product focus, and stage: ${company.fundingStage}), aligns it directly with the candidate's resume, explicitly states that the candidate has deep knowledge and hands-on experience in that exact area and is suitable for the company${cleanTargetRole ? ` (specifically pitching for a ${cleanTargetRole} role)` : ''}, and mentions that their original resume is attached.
8. STRICT EMAIL BODY FORMATTING REQUIREMENT (MANDATORY):
   Write clean, natural plain-text paragraphs with professional spacing — ZERO markdown formatting artifacts.
   - NEVER use markdown symbols anywhere in \`emailBody\`, \`tailoredCoverNote\`, or \`emailSubject\` (no \`**bold**\`, no \`*italics*\`, no backticks, no \`###\` headings, no \`[text](url)\` links, no \`---\` dividers, and no \`Subject:\` line inside the body).
   - DO NOT include any email address in the email body or sign-off at the end. Include the candidate's phone number instead.${
     useMinimalProjects
       ? `
   - MINIMAL PROJECT DESCRIPTION MODE (ENABLED BY CANDIDATE): Keep the email body brief, crisp, and high-level (under 140 words total). Mention past projects with ONLY minimal, plain-language descriptions (at most 1 short phrase or 1 brief high-level sentence per point). Do NOT include deep technical implementation details, long architecture explanations, or heavy technical jargon — direct the reader to the attached resume for full project and technical details.`
       : ''
   }
   - Format \`emailBody\` (and \`tailoredCoverNote\`) into 5 clean sections separated by blank lines (\`\\n\\n\`):
     1. Greeting line: \`Hi [Founder Name(s)],\`
     2. Opening Paragraph (2–3 concise sentences): Reference what ${company.company} builds (from their About page) and state why you are reaching out (applying for the matched opening or pitching domain alignment${cleanTargetRole ? ` for a ${cleanTargetRole} opportunity` : ''}).
     3. Highlights Section (${useMinimalProjects ? '2 short, high-level bullet points (1 brief line each, minimal project/technical detail)' : '2–3 crisp bullet points'}, each starting with \`• \`): Map ${useMinimalProjects ? 'high-level domain relevance and brief project outcomes' : 'specific technical skills, projects, and domain achievements'} from the candidate's resume to ${company.company}'s product and needs.
     4. Closing Paragraph (1–2 sentences): Note that the candidate's original resume (${resume.fileName || 'Resume.pdf'}) is attached and suggest a brief conversation.
     5. Sign-off on separate lines (NO email address; use phone number instead):
        \`Best regards,\`
        \`${resume.candidateName || 'Candidate'}\`${effectiveCandidatePhone ? `\n        \`${effectiveCandidatePhone}\`` : ''}
   - Never include placeholder brackets such as \`[Insert Skill]\` or \`[Your Name]\`.`;

    const { response: structuredResponse, modelUsed } =
      await generateContentWithFallback({
        contents: synthesisPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              aboutSummary: {
                type: Type.STRING,
                description:
                  'Thorough summary of what the company does and needs based on their About page and profile.',
              },
              companyNeeds: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  '3-4 specific technical or product priorities the company needs at their current stage.',
              },
              careersAnalysis: {
                type: Type.STRING,
                description:
                  'Findings from visiting the company career page and checking openings against the resume.',
              },
              careersPageUrl: {
                type: Type.STRING,
                description: 'Best URL for the company careers or job board page.',
              },
              matchStatus: {
                type: Type.STRING,
                description: 'Either MATCH_FOUND or NO_OPENING_ALIGNMENT_PITCH',
              },
              matchedOpenings: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    locationOrType: { type: Type.STRING },
                    matchReason: { type: Type.STRING },
                    applyUrl: { type: Type.STRING },
                    applicationEmail: { type: Type.STRING },
                    tailoredCoverNote: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'matchReason',
                    'applyUrl',
                    'tailoredCoverNote',
                  ],
                },
              },
              alignmentPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Specific points showing how the candidate resume aligns with the company profile and domain.',
              },
              emailSubject: {
                type: Type.STRING,
                description:
                  'Proper, tailored plain-text email subject line without markdown or quotes.',
              },
              emailBody: {
                type: Type.STRING,
                description:
                  'Complete, markdown-free, well-formatted multi-paragraph plain text email body with blank lines between paragraphs and bullet points.',
              },
            },
            required: [
              'aboutSummary',
              'companyNeeds',
              'careersAnalysis',
              'matchStatus',
              'matchedOpenings',
              'alignmentPoints',
              'emailSubject',
              'emailBody',
            ],
          },
        },
      });

    const resultData = JSON.parse((structuredResponse.text ?? '{}').trim());

    const formatContext = {
      candidateName: resume.candidateName || '',
      candidateEmail: effectiveSenderEmail,
      candidatePhone: effectiveCandidatePhone,
      companyName: company.company || '',
      founders: company.founders || '',
    };

    const formattedSubject = sanitizeEmailSubject(resultData.emailSubject || '');
    const formattedEmailBody = formatEmailBody(
      resultData.emailBody || '',
      formatContext
    );
    const formattedOpenings = Array.isArray(resultData.matchedOpenings)
      ? resultData.matchedOpenings.map((job: any) => ({
          ...job,
          tailoredCoverNote: formatEmailBody(
            job.tailoredCoverNote || '',
            formatContext
          ),
        }))
      : [];

    const responsePayload = {
      ...resultData,
      emailSubject: formattedSubject,
      emailBody: formattedEmailBody,
      matchedOpenings: formattedOpenings,
      careersPageUrl: resultData.careersPageUrl || fallbackCareersUrl,
      crawledPages,
      groundingUrls,
      modelUsed,
      researchedAt: new Date().toISOString(),
    };

    researchResultCache.set(cacheKey, {
      expiresAt: Date.now() + 30 * 60 * 1000,
      payload: responsePayload,
    });

    return res.json(responsePayload);
  } catch (error: any) {
    const status = error?.status === 429 ? 429 : 500;
    if (status === 429) {
      console.warn('Research & draft quota notice:', error?.message);
    } else {
      console.error('Research & draft error:', error?.message || error);
    }
    return res.status(status).json({
      error:
        error?.message ||
        'Failed to research company and generate email draft.',
      retryAfterSeconds: error?.retryAfterSeconds,
    });
  }
});

async function startServer() {
  const PORT = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CareerPulse server running on http://localhost:${PORT}`);
  });
}

startServer();
