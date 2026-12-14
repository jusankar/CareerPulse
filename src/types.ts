export interface CompanyRow {
  id: string;
  company: string;
  founders: string;
  emailId: string;
  sector: string;
  subSector: string;
  founded: string;
  ycBatch: string;
  fundingStage: string;
  companyStatus: string;
  website: string;
  source: string;
  // Research & Email Draft State
  status: 'idle' | 'researching' | 'ready' | 'draft_saved' | 'error';
  errorMessage?: string;
  research?: CompanyResearchResult;
  gmailDraftId?: string;
  draftSavedAt?: string;
  appliedJobs?: string[]; // List of job titles marked as applied or staged
}

export interface MatchedOpening {
  title: string;
  locationOrType?: string;
  matchReason: string;
  applyUrl?: string;
  applicationEmail?: string;
  tailoredCoverNote?: string;
}

export interface CrawledPageInfo {
  url: string;
  label: string;
  snippet: string;
}

export interface GroundingUrlInfo {
  uri: string;
  title: string;
}

export interface CompanyResearchResult {
  aboutSummary: string;
  companyNeeds: string[];
  careersAnalysis: string;
  careersPageUrl?: string;
  matchStatus: 'MATCH_FOUND' | 'NO_OPENING_ALIGNMENT_PITCH';
  matchedOpenings: MatchedOpening[];
  alignmentPoints: string[];
  emailSubject: string;
  emailBody: string;
  crawledPages?: CrawledPageInfo[];
  groundingUrls?: GroundingUrlInfo[];
  researchedAt?: string;
}

export interface ResumeProfile {
  candidateName: string;
  headline: string;
  email: string;
  phone?: string;
  linkedinUrl?: string;
  portfolioUrl?: string;
  skills: string[];
  experienceSummary: string;
  fullExtractedText: string;
  // Original file attachment fields so original resume is attached to Gmail drafts
  fileName?: string;
  originalFileBase64?: string;
  originalFileMimeType?: string;
  originalFileSizeBytes?: number;
}

// Normalize arbitrary header strings to map to the 11 spreadsheet columns:
// Company, Founders, Email ID, Sector, Sub-sector, Founded, YC Batch, Funding / Stage, Company Status, Website, Source
export function mapRawRowsToCompanies(rows: Record<string, any>[]): CompanyRow[] {
  return rows
    .map((row, idx): CompanyRow | null => {
      const getVal = (candidates: string[]): string => {
        const keys = Object.keys(row);
        for (const candidate of candidates) {
          const exactKey = keys.find(
            (k) => k.trim().toLowerCase() === candidate.toLowerCase()
          );
          if (exactKey && row[exactKey] != null) {
            return String(row[exactKey]).trim();
          }
        }
        for (const candidate of candidates) {
          const partialKey = keys.find((k) =>
            k.trim().toLowerCase().includes(candidate.toLowerCase())
          );
          if (partialKey && row[partialKey] != null) {
            return String(row[partialKey]).trim();
          }
        }
        return '';
      };

      const company = getVal(['Company', 'Company Name', 'Name', 'Organization']);
      const founders = getVal(['Founders', 'Founder', 'Co-Founders', 'CEO']);
      const emailId = getVal(['Email ID', 'Email', 'Contact Email', 'Founder Email']);
      const sector = getVal(['Sector', 'Industry', 'Category']);
      const subSector = getVal(['Sub-sector', 'Subsector', 'Sub Sector', 'Vertical', 'Niche']);
      const founded = getVal(['Founded', 'Year Founded', 'Founded Year']);
      const ycBatch = getVal(['YC Batch', 'Batch', 'Y Combinator']);
      const fundingStage = getVal(['Funding / Stage', 'Funding', 'Stage', 'Funding Stage']);
      const companyStatus = getVal(['Company Status', 'Status', 'Operating Status']) || 'Active';
      const website = getVal(['Website', 'URL', 'Domain', 'Site', 'Web']);
      const source = getVal(['Source', 'Lead Source', 'Origin', 'Directory']);

      if (!company && !website && !emailId) {
        return null;
      }

      return {
        id: `company-${Date.now()}-${idx}`,
        company: company || website || `Company ${idx + 1}`,
        founders,
        emailId,
        sector,
        subSector,
        founded,
        ycBatch,
        fundingStage,
        companyStatus,
        website,
        source,
        status: 'idle',
      };
    })
    .filter((item): item is CompanyRow => item !== null);
}

export function map2DValuesToCompanies(values: string[][]): CompanyRow[] {
  if (!values || values.length < 2) return [];
  const headers = values[0].map((h) => String(h || '').trim());
  const records: Record<string, string>[] = [];

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!row || row.every((cell) => !String(cell || '').trim())) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, colIdx) => {
      if (h) {
        obj[h] = row[colIdx] != null ? String(row[colIdx]).trim() : '';
      }
    });
    records.push(obj);
  }

  return mapRawRowsToCompanies(records);
}

export const SAMPLE_COMPANIES: CompanyRow[] = [
  {
    id: 'sample-1',
    company: 'PostHog',
    founders: 'James Hawkins, Tim Glaser',
    emailId: 'founders@posthog.com',
    sector: 'Developer Tools',
    subSector: 'Product Analytics & Feature Flags',
    founded: '2020',
    ycBatch: 'W20',
    fundingStage: 'Series B',
    companyStatus: 'Active',
    website: 'https://posthog.com',
    source: 'YC Directory',
    status: 'idle',
  },
  {
    id: 'sample-2',
    company: 'Supabase',
    founders: 'Paul Copplestone, Ant Wilson',
    emailId: 'founders@supabase.io',
    sector: 'B2B SaaS & Infrastructure',
    subSector: 'Open Source Postgres & Backend-as-a-Service',
    founded: '2020',
    ycBatch: 'S20',
    fundingStage: 'Series C',
    companyStatus: 'Active',
    website: 'https://supabase.com',
    source: 'YC Directory',
    status: 'idle',
  },
  {
    id: 'sample-3',
    company: 'Trigger.dev',
    founders: 'Matt Aitken, Eric Allam, Daneth',
    emailId: 'founders@trigger.dev',
    sector: 'Developer Tools',
    subSector: 'Background Jobs & AI Workflow Orchestration',
    founded: '2022',
    ycBatch: 'W23',
    fundingStage: 'Seed',
    companyStatus: 'Active',
    website: 'https://trigger.dev',
    source: 'YC Directory',
    status: 'idle',
  },
  {
    id: 'sample-4',
    company: 'Resend',
    founders: 'Zeno Rocha, Bu Kinoshita',
    emailId: 'founders@resend.com',
    sector: 'Developer Tools',
    subSector: 'Transactional Email API for Developers',
    founded: '2023',
    ycBatch: 'W23',
    fundingStage: 'Series A',
    companyStatus: 'Active',
    website: 'https://resend.com',
    source: 'YC Directory',
    status: 'idle',
  },
];

export const DEFAULT_SAMPLE_RESUME: ResumeProfile = {
  candidateName: 'Alex Rivera',
  headline: 'Full-Stack Software Engineer & Cloud Systems Specialist',
  email: '',
  skills: [
    'TypeScript',
    'React',
    'Node.js',
    'Python',
    'PostgreSQL',
    'Distributed Systems',
    'REST & GraphQL APIs',
    'Cloud Infrastructure (GCP / AWS)',
    'LLM & Agentic Workflows',
    'Developer Experience (DX)',
  ],
  experienceSummary:
    'Full-stack engineer experienced in building high-throughput developer tools, data pipelines, and cloud-native web applications. Strong track record in optimizing Postgres queries, designing scalable APIs, and shipping customer-facing product features rapidly in startup environments.',
  fileName: 'Candidate_Resume.txt',
  fullExtractedText: `ALEX RIVERA
Full-Stack Software Engineer

SUMMARY
Full-Stack Software Engineer with deep hands-on experience designing and scaling B2B SaaS platforms, developer infrastructure, real-time analytics pipelines, and AI-integrated workflows. Adept at taking products from 0-to-1 and scaling distributed backend architectures.

CORE SKILLS
- Languages: TypeScript, JavaScript, Python, SQL, Go
- Frontend: React, Next.js, Tailwind CSS, State Management, Performance Optimization
- Backend & Data: Node.js, Express, PostgreSQL, Redis, Event-Driven Queues, Webhook Orchestration
- Cloud & DevOps: Google Cloud Platform (Cloud Run, BigQuery), AWS, Docker, CI/CD

EXPERIENCE HIGHLIGHTS
- Built and scaled real-time telemetry and event ingestion pipelines handling millions of daily events with sub-second query latency.
- Architected reliable background worker queues, retry orchestration, and developer SDKs used by engineering teams.
- Designed intuitive developer consoles, API documentation, and self-serve onboarding flows that improved activation rates by 45%.`,
};
