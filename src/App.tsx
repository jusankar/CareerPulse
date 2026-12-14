/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Sparkles,
  Mail,
  CheckCircle2,
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Clock,
  Briefcase,
  LogOut,
  Trash2,
  Paperclip,
  Send,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  CompanyRow,
  CompanyResearchResult,
  MatchedOpening,
  ResumeProfile,
  SAMPLE_COMPANIES,
  DEFAULT_SAMPLE_RESUME,
} from './types';
import {
  initAuth,
  googleSignIn,
  logout,
  createGmailDraft,
  utf8ToBase64,
  sanitizeRecipientEmail,
  formatEmailBodyPlainText,
  sanitizeEmailSubject,
  extractPhoneFromText,
  EmailFormatContext,
} from './services/googleWorkspace';
import {
  loadOriginalResumeBinary,
  isValidPdfBase64,
} from './utils/resumeFileStore';
import { SetupPanel } from './components/SetupPanel';
import { ResearchInspector } from './components/ResearchInspector';
import { ConfirmDraftModal } from './components/ConfirmDraftModal';

const STORAGE_KEY_COMPANIES = 'careerpulse_companies_v2';
const STORAGE_KEY_RESUME = 'careerpulse_resume_v2';
const STORAGE_KEY_EMAIL = 'careerpulse_gmail_account_v1';
const STORAGE_KEY_ROLE = 'careerpulse_target_role_v1';
const STORAGE_KEY_MINIMAL_PROJECTS = 'careerpulse_minimal_projects_v1';

function getEffectiveCandidatePhone(resume: ResumeProfile): string {
  return (
    resume.phone?.trim() ||
    extractPhoneFromText(resume.fullExtractedText) ||
    ''
  );
}

/**
 * Normalize a company's research email subject, cold outreach body, and matching
 * job cover notes so every generated message has clean paragraphs, professional
 * spacing, phone-number sign-off (no email in body), and zero markdown artifacts.
 */
function normalizeResearchEmails(
  research: CompanyResearchResult,
  context: EmailFormatContext
): CompanyResearchResult {
  return {
    ...research,
    emailSubject: sanitizeEmailSubject(research.emailSubject || ''),
    emailBody: formatEmailBodyPlainText(research.emailBody || '', context),
    matchedOpenings: Array.isArray(research.matchedOpenings)
      ? research.matchedOpenings.map((job) => ({
          ...job,
          tailoredCoverNote: job.tailoredCoverNote
            ? formatEmailBodyPlainText(job.tailoredCoverNote, context)
            : job.tailoredCoverNote,
        }))
      : [],
  };
}

/**
 * Build a cleanly formatted job application outreach email body with proper
 * greeting, company/role context, resume alignment highlights, attachment note,
 * and multi-line signature ending with the candidate's phone number (no email).
 */
function buildFormattedJobApplicationBody(
  company: CompanyRow,
  job: MatchedOpening,
  resume: ResumeProfile,
  senderEmail: string
): string {
  const candidatePhone = getEffectiveCandidatePhone(resume);
  const formatContext: EmailFormatContext = {
    candidateName: resume.candidateName || '',
    candidateEmail: senderEmail,
    candidatePhone,
    companyName: company.company || '',
    founders: company.founders || '',
  };

  if (job.tailoredCoverNote && job.tailoredCoverNote.trim().length > 60) {
    const cleanedNote = formatEmailBodyPlainText(
      job.tailoredCoverNote,
      formatContext
    );
    const hasGreeting = /^(?:Hi|Hey|Hello|Dear|Greetings)\b/i.test(cleanedNote);
    const hasSignOff =
      /(?:Best regards|Warm regards|Kind regards|Sincerely|Regards|Best|Thanks|Thank you)[,!]?\s*\n/i.test(
        cleanedNote
      );

    if (hasGreeting && hasSignOff) {
      return cleanedNote;
    }

    const greeting = `Hi ${company.founders || `${company.company} Team`},`;
    const signatureLines = [
      'Best regards,',
      resume.candidateName || 'Candidate',
      candidatePhone,
    ].filter(Boolean);

    const sections: string[] = [];
    if (!hasGreeting) sections.push(greeting);
    sections.push(cleanedNote);
    if (!hasSignOff) sections.push(signatureLines.join('\n'));
    return formatEmailBodyPlainText(sections.join('\n\n'), formatContext);
  }

  const greeting = `Hi ${company.founders || `${company.company} Team`},`;
  const opening = `I am writing to apply for the ${job.title} role at ${company.company}. After reviewing your work${company.sector ? ` in ${company.sector}` : ''}, I am excited by what your team is building and believe my background is a strong match for this position.`;

  const alignmentHighlights = (company.research?.alignmentPoints || [])
    .filter((pt) => pt && pt.trim())
    .slice(0, 3)
    .map((pt) => `• ${pt.trim()}`);

  const closing = `I have attached my original resume (${resume.fileName || 'Resume.pdf'}) for your review and would welcome the chance to discuss how I can contribute to ${company.company}.`;

  const signatureLines = [
    'Best regards,',
    resume.candidateName || 'Candidate',
    candidatePhone,
    resume.linkedinUrl || resume.portfolioUrl || '',
  ].filter(Boolean);

  const paragraphs = [
    greeting,
    opening,
    ...(alignmentHighlights.length > 0
      ? [alignmentHighlights.join('\n')]
      : []),
    closing,
    signatureLines.join('\n'),
  ];

  return formatEmailBodyPlainText(paragraphs.join('\n\n'), formatContext);
}

export default function App() {
  const [resume, setResume] = useState<ResumeProfile>(() => {
    try {
      const saved =
        localStorage.getItem(STORAGE_KEY_RESUME) ||
        localStorage.getItem('pitchdraft_resume_v1');
      if (saved) {
        return JSON.parse(saved);
      }
    } catch {
      // Fallback to default resume
    }
    return {
      ...DEFAULT_SAMPLE_RESUME,
      originalFileBase64: utf8ToBase64(DEFAULT_SAMPLE_RESUME.fullExtractedText),
      originalFileMimeType: 'text/plain',
    };
  });

  // Persisted companies state (auto-formatting any previously saved email bodies with phone sign-off)
  const [companies, setCompanies] = useState<CompanyRow[]>(() => {
    try {
      const saved =
        localStorage.getItem(STORAGE_KEY_COMPANIES) ||
        localStorage.getItem('pitchdraft_companies_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const initialPhone = getEffectiveCandidatePhone(resume);
          return parsed.map((c: CompanyRow) =>
            c.research
              ? {
                  ...c,
                  research: normalizeResearchEmails(c.research, {
                    candidateName: resume.candidateName,
                    candidatePhone: initialPhone,
                    companyName: c.company,
                    founders: c.founders,
                  }),
                }
              : c
          );
        }
      }
    } catch {
      // Fallback to sample companies
    }
    return SAMPLE_COMPANIES;
  });

  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(
    () => companies[0]?.id || null
  );

  // Configurable Target Gmail Account (no hardcoded email) & Optional Target Role/Title (e.g. Internship)
  const [targetGmailAccount, setTargetGmailAccount] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_EMAIL) || '';
    } catch {
      return '';
    }
  });

  const [targetRoleTitle, setTargetRoleTitle] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_ROLE) || '';
    } catch {
      return '';
    }
  });

  const [minimalProjectDescription, setMinimalProjectDescription] =
    useState<boolean>(() => {
      try {
        return localStorage.getItem(STORAGE_KEY_MINIMAL_PROJECTS) === 'true';
      } catch {
        return false;
      }
    });

  // Multi-page navigation state (synced with URL hash for browser back/forward)
  const [activePage, setActivePage] = useState<
    'setup' | 'listing' | 'inspector'
  >(() => {
    const hash = window.location.hash.replace(/^#\/?/, '');
    if (hash === 'setup' || hash === 'listing' || hash === 'inspector') {
      return hash;
    }
    return 'setup';
  });

  const navigateToPage = (page: 'setup' | 'listing' | 'inspector') => {
    setActivePage(page);
    if (window.location.hash !== `#/${page}`) {
      window.history.pushState(null, '', `#/${page}`);
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace(/^#\/?/, '');
      if (hash === 'setup' || hash === 'listing' || hash === 'inspector') {
        setActivePage(hash);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Filter, Search & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'idle' | 'ready' | 'draft_saved'
  >('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Batch Research state
  const [isBatchResearching, setIsBatchResearching] = useState(false);

  // Google Workspace Auth state
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [toastMessage, setToastMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Confirmation modal state for creating Gmail Drafts
  const [confirmModalCompanies, setConfirmModalCompanies] = useState<
    CompanyRow[]
  >([]);
  const [isSavingDrafts, setIsSavingDrafts] = useState(false);
  const [draftModalError, setDraftModalError] = useState<string | null>(null);

  // Restore exact original uploaded resume binary (preserving PDF links) from IndexedDB on load
  useEffect(() => {
    let cancelled = false;
    loadOriginalResumeBinary().then((stored) => {
      if (cancelled || !stored?.base64Data) return;
      setResume((prev) => ({
        ...prev,
        fileName: stored.fileName || prev.fileName,
        originalFileBase64: stored.base64Data,
        originalFileMimeType: stored.mimeType || prev.originalFileMimeType,
        originalFileSizeBytes: stored.sizeBytes || prev.originalFileSizeBytes,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = initAuth(
      (authedUser, token) => {
        setUser(authedUser);
        setAccessToken(token);
        setNeedsAuth(false);
        if (authedUser.email) {
          setTargetGmailAccount((prev) => prev || authedUser.email || '');
        }
      },
      () => {
        setUser(null);
        setAccessToken(null);
        setNeedsAuth(true);
      }
    );
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_COMPANIES, JSON.stringify(companies));
    } catch {
      // Ignore storage quota errors
    }
  }, [companies]);

  useEffect(() => {
    try {
      // Keep localStorage lightweight so large PDFs never trigger QuotaExceededError
      // (the full lossless original PDF binary is safely persisted in IndexedDB).
      const payloadToStore =
        resume.originalFileBase64 && resume.originalFileBase64.length > 250000
          ? { ...resume, originalFileBase64: undefined }
          : resume;
      localStorage.setItem(STORAGE_KEY_RESUME, JSON.stringify(payloadToStore));
    } catch {
      try {
        const { originalFileBase64: _omit, ...lightweight } = resume;
        localStorage.setItem(STORAGE_KEY_RESUME, JSON.stringify(lightweight));
      } catch {
        // Ignore storage quota errors
      }
    }
  }, [resume]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_EMAIL, targetGmailAccount);
    } catch {
      // Ignore storage quota errors
    }
  }, [targetGmailAccount]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_ROLE, targetRoleTitle);
    } catch {
      // Ignore storage quota errors
    }
  }, [targetRoleTitle]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY_MINIMAL_PROJECTS,
        String(minimalProjectDescription)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [minimalProjectDescription]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToastMessage({ type, text });
    setTimeout(() => {
      setToastMessage((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  };

  const handleGoogleLogin = async () => {
    setIsLoggingIn(true);
    try {
      const result = await googleSignIn(targetGmailAccount);
      if (result) {
        setUser(result.user);
        setAccessToken(result.accessToken);
        setNeedsAuth(false);
        if (result.user.email && !targetGmailAccount) {
          setTargetGmailAccount(result.user.email);
        }
        showToast(
          'success',
          `Connected Google Workspace account (${result.user.email || targetGmailAccount || 'Gmail'}).`
        );
      }
    } catch (err: any) {
      showToast(
        'error',
        err?.message || 'Google Sign-In was cancelled or failed.'
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleGoogleLogout = async () => {
    await logout();
    setUser(null);
    setAccessToken(null);
    setNeedsAuth(true);
    showToast('success', 'Signed out of Google Workspace.');
  };

  // Run deep website research (About page + Careers page) & email drafting for a single company
  const handleRunResearch = async (
    target: CompanyRow
  ): Promise<{ ok: boolean; quotaExhausted?: boolean; errorMessage?: string }> => {
    setSelectedCompanyId(target.id);
    setCompanies((prev) =>
      prev.map((c) =>
        c.id === target.id
          ? { ...c, status: 'researching', errorMessage: undefined }
          : c
      )
    );

    try {
      const candidatePhone = getEffectiveCandidatePhone(resume);
      const response = await fetch('/api/research-and-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company: target,
          resume: {
            candidateName: resume.candidateName,
            headline: resume.headline,
            email: resume.email,
            phone: candidatePhone,
            skills: resume.skills,
            experienceSummary: resume.experienceSummary,
            fullExtractedText: resume.fullExtractedText,
            fileName: resume.fileName,
          },
          senderEmail: targetGmailAccount || user?.email || resume.email || '',
          targetRoleTitle: targetRoleTitle.trim(),
          minimalProjectDescription,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        const err: any = new Error(data.error || 'Research request failed');
        err.status = response.status;
        throw err;
      }

      const effectiveSender =
        targetGmailAccount || user?.email || resume.email || '';
      const formattedData = normalizeResearchEmails(data, {
        candidateName: resume.candidateName,
        candidateEmail: effectiveSender,
        candidatePhone,
        companyName: target.company,
        founders: target.founders,
      });

      setCompanies((prev) =>
        prev.map((c) =>
          c.id === target.id
            ? {
                ...c,
                status: 'ready',
                research: formattedData,
                errorMessage: undefined,
              }
            : c
        )
      );
      return { ok: true };
    } catch (err: any) {
      const errorMessage =
        err?.message || 'Failed to research company website.';
      const quotaExhausted =
        err?.status === 429 ||
        /quota|resource_exhausted|rate limit/i.test(errorMessage);
      setCompanies((prev) =>
        prev.map((c) =>
          c.id === target.id
            ? {
                ...c,
                status: 'error',
                errorMessage,
              }
            : c
        )
      );
      return { ok: false, quotaExhausted, errorMessage };
    }
  };

  // Run research for all unresearched companies sequentially with gentle pacing for free-tier RPM
  const handleResearchAllCompanies = async () => {
    if (isBatchResearching) return;
    const pendingList = companies.filter(
      (c) => c.status === 'idle' || c.status === 'error'
    );
    const listToProcess = pendingList.length > 0 ? pendingList : companies;
    if (listToProcess.length === 0) return;

    setIsBatchResearching(true);
    let completedCount = 0;
    let stoppedByQuota: string | null = null;

    for (let i = 0; i < listToProcess.length; i++) {
      const company = listToProcess[i];
      const result = await handleRunResearch(company);
      if (result.ok) {
        completedCount++;
        if (i < listToProcess.length - 1) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      } else if (result.quotaExhausted) {
        stoppedByQuota =
          result.errorMessage ||
          'Free-tier API quota exhausted across available models.';
        break;
      }
    }

    setIsBatchResearching(false);
    if (stoppedByQuota) {
      showToast(
        'error',
        completedCount > 0
          ? `Completed ${completedCount} companies before pausing: ${stoppedByQuota}`
          : stoppedByQuota
      );
    } else {
      showToast(
        'success',
        `Completed website research, job matching, and email generation for ${completedCount} companies.`
      );
    }
  };

  const handleUpdateDraftFields = (
    companyId: string,
    updates: { emailId?: string; emailSubject?: string; emailBody?: string }
  ) => {
    setCompanies((prev) =>
      prev.map((c) => {
        if (c.id !== companyId) return c;
        const updatedEmailId =
          updates.emailId !== undefined ? updates.emailId : c.emailId;
        const updatedResearch = c.research
          ? {
              ...c.research,
              emailSubject:
                updates.emailSubject !== undefined
                  ? updates.emailSubject
                  : c.research.emailSubject,
              emailBody:
                updates.emailBody !== undefined
                  ? updates.emailBody
                  : c.research.emailBody,
            }
          : undefined;
        return {
          ...c,
          emailId: updatedEmailId,
          research: updatedResearch,
        };
      })
    );
  };

  // Apply to a matching job opening found on the company's career page
  const handleApplyToMatchingJob = (
    company: CompanyRow,
    job: MatchedOpening,
    mode: 'email_draft' | 'copy_packet'
  ) => {
    // Record that we initiated an application for this matching job
    const updatedApplied = Array.from(
      new Set([...(company.appliedJobs || []), job.title])
    );

    const effectiveSender =
      targetGmailAccount || user?.email || resume.email || '';

    if (mode === 'copy_packet') {
      const coverNote = buildFormattedJobApplicationBody(
        company,
        job,
        resume,
        effectiveSender
      );
      if (coverNote) {
        navigator.clipboard.writeText(coverNote);
      }
      setCompanies((prev) =>
        prev.map((c) =>
          c.id === company.id ? { ...c, appliedJobs: updatedApplied } : c
        )
      );
      showToast(
        'success',
        `Copied tailored application note for "${job.title}" at ${company.company} and opened the job portal.`
      );
      return;
    }

    // mode === 'email_draft': configure email composer specifically for this job application and open Gmail draft confirmation
    const appSubject = sanitizeEmailSubject(
      `Application for ${job.title} — ${resume.candidateName || 'Candidate'}`
    );
    const appBody = buildFormattedJobApplicationBody(
      company,
      job,
      resume,
      effectiveSender
    );

    const targetEmail =
      job.applicationEmail?.replace(/^mailto:/i, '').trim() ||
      company.emailId ||
      `careers@${(company.website || company.company)
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .toLowerCase()}`;

    const updatedCompany: CompanyRow = {
      ...company,
      emailId: targetEmail,
      appliedJobs: updatedApplied,
      research: company.research
        ? {
            ...company.research,
            emailSubject: appSubject,
            emailBody: appBody,
          }
        : undefined,
    };

    setCompanies((prev) =>
      prev.map((c) => (c.id === company.id ? updatedCompany : c))
    );

    handleRequestSaveToGmail([updatedCompany]);
  };

  // Open confirmation modal immediately when user clicks Save to Gmail Drafts
  const handleRequestSaveToGmail = (targetCompanies: CompanyRow[]) => {
    const validTargets = targetCompanies.filter((c) => c.research);
    if (validTargets.length === 0) {
      showToast(
        'error',
        'Please study the company website and generate an email before saving to Gmail Drafts.'
      );
      return;
    }
    setDraftModalError(null);
    setConfirmModalCompanies(validTargets);
  };

  // Execute confirmed Gmail Draft creation with the user's original resume attached
  const handleConfirmCreateDrafts = async () => {
    if (confirmModalCompanies.length === 0) return;
    setIsSavingDrafts(true);
    setDraftModalError(null);

    let activeToken = accessToken;
    let activeUser = user;

    // If not yet authenticated or token missing, trigger Google Sign-In directly from this button click
    if (needsAuth || !activeToken) {
      try {
        const res = await googleSignIn(targetGmailAccount);
        if (!res) {
          setIsSavingDrafts(false);
          setDraftModalError('Google Sign-In was cancelled.');
          return;
        }
        activeUser = res.user;
        activeToken = res.accessToken;
        setUser(res.user);
        setAccessToken(res.accessToken);
        setNeedsAuth(false);
        if (res.user.email && !targetGmailAccount) {
          setTargetGmailAccount(res.user.email);
        }
      } catch (err: any) {
        setIsSavingDrafts(false);
        setDraftModalError(
          err?.message ||
            'Could not complete Google Sign-In. Please allow popups and accept Gmail permissions.'
        );
        return;
      }
    }

    // Prepare the exact original resume attachment payload (preserving PDF links bit-for-bit)
    let attachmentFilename =
      resume.fileName ||
      `${(resume.candidateName || 'Candidate').replace(/\s+/g, '_')}_Resume.txt`;
    let attachmentBase64 = resume.originalFileBase64 || '';
    let attachmentMimeType =
      resume.originalFileMimeType ||
      (attachmentFilename.toLowerCase().endsWith('.pdf')
        ? 'application/pdf'
        : attachmentFilename.toLowerCase().endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'text/plain');

    // Always try loading lossless original binary from IndexedDB if missing or invalid PDF in state
    const expectsPdf = attachmentFilename.toLowerCase().endsWith('.pdf');
    if (!attachmentBase64 || (expectsPdf && !isValidPdfBase64(attachmentBase64))) {
      const storedBinary = await loadOriginalResumeBinary();
      if (storedBinary?.base64Data) {
        attachmentBase64 = storedBinary.base64Data;
        attachmentFilename = storedBinary.fileName || attachmentFilename;
        attachmentMimeType = storedBinary.mimeType || attachmentMimeType;
      }
    }

    if (expectsPdf && !isValidPdfBase64(attachmentBase64)) {
      setIsSavingDrafts(false);
      setDraftModalError(
        `The original PDF binary for "${attachmentFilename}" is not currently loaded in this browser session. Please re-upload your original PDF under "2. Candidate Resume & Attachment" so all embedded PDF links are preserved intact.`
      );
      return;
    }

    if (!attachmentBase64) {
      attachmentBase64 = utf8ToBase64(resume.fullExtractedText || '');
      attachmentMimeType = 'text/plain';
    }

    let successCount = 0;
    let lastError: string | null = null;
    const activeAccountLabel =
      targetGmailAccount || activeUser?.email || 'your Gmail account';

    for (const comp of confirmModalCompanies) {
      if (!comp.research) continue;
      const recipientEmail = sanitizeRecipientEmail(
        comp.emailId,
        comp.website || comp.company
      );

      const formatContext: EmailFormatContext = {
        candidateName: resume.candidateName || '',
        candidateEmail:
          targetGmailAccount || activeUser?.email || resume.email || '',
        candidatePhone: getEffectiveCandidatePhone(resume),
        companyName: comp.company || '',
        founders: comp.founders || '',
      };
      const cleanSubject = sanitizeEmailSubject(comp.research.emailSubject);
      const cleanBody = formatEmailBodyPlainText(
        comp.research.emailBody,
        formatContext
      );

      try {
        const draftRes = await createGmailDraft({
          to: recipientEmail,
          subject: cleanSubject,
          body: cleanBody,
          fromEmail: activeAccountLabel,
          accessTokenOverride: activeToken,
          attachment: {
            filename: attachmentFilename,
            mimeType: attachmentMimeType,
            base64Data: attachmentBase64,
          },
        });

        successCount++;
        setCompanies((prev) =>
          prev.map((c) =>
            c.id === comp.id
              ? {
                  ...c,
                  status: 'draft_saved',
                  gmailDraftId: draftRes.id,
                  draftSavedAt: new Date().toISOString(),
                  research: c.research
                    ? {
                        ...c.research,
                        emailSubject: cleanSubject,
                        emailBody: cleanBody,
                      }
                    : c.research,
                }
              : c
          )
        );
      } catch (err: any) {
        if (
          err?.message === 'AUTH_REQUIRED' ||
          err?.message === 'INSUFFICIENT_PERMISSION'
        ) {
          setNeedsAuth(true);
          setAccessToken(null);
          lastError =
            err?.message === 'INSUFFICIENT_PERMISSION'
              ? 'Gmail draft permission was not granted during Google Sign-In. Please click Confirm again and ensure the Gmail permission checkbox is checked on the Google consent screen.'
              : 'Your Google session expired. Please click Confirm again to re-authenticate.';
          break;
        } else {
          lastError = `Failed to create Gmail draft for ${comp.company}: ${err?.message}`;
        }
      }
    }

    setIsSavingDrafts(false);

    if (lastError && successCount === 0) {
      setDraftModalError(lastError);
      showToast('error', lastError);
      return;
    }

    setConfirmModalCompanies([]);

    if (successCount > 0) {
      showToast(
        'success',
        `Saved ${successCount} tailored email ${
          successCount === 1 ? 'draft' : 'drafts'
        } with original resume (${attachmentFilename}) attached to your Gmail Drafts (${activeAccountLabel}).`
      );
    }
  };

  const handleDeleteCompany = (id: string) => {
    setCompanies((prev) => {
      const next = prev.filter((c) => c.id !== id);
      if (selectedCompanyId === id) {
        setSelectedCompanyId(next[0]?.id || null);
      }
      return next;
    });
  };

  const filteredCompanies = useMemo(() => {
    return companies.filter((c) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'ready' && c.status !== 'ready') return false;
        if (statusFilter === 'draft_saved' && c.status !== 'draft_saved')
          return false;
        if (statusFilter === 'idle' && c.status !== 'idle') return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        c.company.toLowerCase().includes(q) ||
        c.founders.toLowerCase().includes(q) ||
        c.sector.toLowerCase().includes(q) ||
        c.subSector.toLowerCase().includes(q) ||
        c.emailId.toLowerCase().includes(q) ||
        c.ycBatch.toLowerCase().includes(q)
      );
    });
  }, [companies, searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredCompanies.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, pageSize]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedCompanies = useMemo(() => {
    const startIdx = (safeCurrentPage - 1) * pageSize;
    return filteredCompanies.slice(startIdx, startIdx + pageSize);
  }, [filteredCompanies, safeCurrentPage, pageSize]);

  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    if (totalPages <= 7) {
      for (let p = 1; p <= totalPages; p++) pages.push(p);
      return pages;
    }
    pages.push(1);
    if (safeCurrentPage > 3) pages.push('ellipsis');
    const start = Math.max(2, safeCurrentPage - 1);
    const end = Math.min(totalPages - 1, safeCurrentPage + 1);
    for (let p = start; p <= end; p++) pages.push(p);
    if (safeCurrentPage < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safeCurrentPage]);

  const selectedCompany = useMemo(
    () => companies.find((c) => c.id === selectedCompanyId) || null,
    [companies, selectedCompanyId]
  );

  // Summary metrics
  const stats = useMemo(() => {
    const total = companies.length;
    const researched = companies.filter(
      (c) => c.status === 'ready' || c.status === 'draft_saved'
    ).length;
    const roleMatches = companies.filter(
      (c) => c.research?.matchStatus === 'MATCH_FOUND'
    ).length;
    const savedDrafts = companies.filter(
      (c) => c.status === 'draft_saved'
    ).length;
    return { total, researched, roleMatches, savedDrafts };
  }, [companies]);

  const readyForDraftCompanies = useMemo(
    () => companies.filter((c) => c.research && c.status !== 'draft_saved'),
    [companies]
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="flex items-center justify-between gap-8 px-6 py-3.5 bg-white border-b border-slate-200 sticky top-0 z-30">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => navigateToPage('setup')}
          className="text-lg font-bold tracking-tight text-slate-900 font-display whitespace-nowrap shrink-0 text-left hover:opacity-80 transition-opacity"
        >
          CareerPulse
        </button>

        {/* Zone 2: Multi-page navigation tabs */}
        <nav className="hidden md:flex items-center gap-1.5 p-1 bg-slate-100 rounded-md text-xs font-medium text-slate-700">
          <button
            type="button"
            onClick={() => navigateToPage('setup')}
            className={`px-3 py-1.5 rounded-xs transition-colors whitespace-nowrap shrink-0 ${
              activePage === 'setup'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            1. Inputs &amp; Resume
          </button>
          <button
            type="button"
            onClick={() => navigateToPage('listing')}
            className={`px-3 py-1.5 rounded-xs transition-colors whitespace-nowrap shrink-0 ${
              activePage === 'listing'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            2. Company Listing ({companies.length})
          </button>
          <button
            type="button"
            onClick={() => navigateToPage('inspector')}
            className={`px-3 py-1.5 rounded-xs transition-colors whitespace-nowrap shrink-0 ${
              activePage === 'inspector'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            3. Job &amp; Draft Inspector
            {selectedCompany ? ` · ${selectedCompany.company}` : ''}
          </button>
          <a
            href="https://mail.google.com/mail/u/0/#drafts"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1"
          >
            <span>Open Gmail Drafts</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </nav>

        {/* Zone 3: 1 primary action (Official Sign in with Google or Connected Account action) */}
        <div className="flex items-center gap-3 shrink-0">
          {needsAuth ? (
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={isLoggingIn}
              className="gsi-material-button"
            >
              <div className="gsi-material-button-state"></div>
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    style={{ display: 'block' }}
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    ></path>
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    ></path>
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    ></path>
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    ></path>
                    <path fill="none" d="M0 0h48v48H0z"></path>
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {isLoggingIn ? 'Connecting...' : 'Sign in with Google'}
                </span>
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGoogleLogout}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
              title="Sign out of Google Workspace"
            >
              <span className="font-mono text-slate-900">
                {user?.email || targetGmailAccount || 'Connected Account'}
              </span>
              <LogOut className="h-3.5 w-3.5 text-slate-500" />
            </button>
          )}
        </div>
      </header>

      {/* Toast Feedback Banner */}
      {toastMessage && (
        <div
          className={`px-6 py-2.5 text-xs font-medium flex items-center justify-between border-b ${
            toastMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-red-50 text-red-800 border-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {toastMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
            )}
            <span>{toastMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="text-xs underline ml-4"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Mobile Page Navigation Bar */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 overflow-x-auto">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md text-xs font-medium">
          <button
            type="button"
            onClick={() => navigateToPage('setup')}
            className={`px-3 py-1.5 rounded-xs whitespace-nowrap shrink-0 ${
              activePage === 'setup'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600'
            }`}
          >
            1. Inputs &amp; Resume
          </button>
          <button
            type="button"
            onClick={() => navigateToPage('listing')}
            className={`px-3 py-1.5 rounded-xs whitespace-nowrap shrink-0 ${
              activePage === 'listing'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600'
            }`}
          >
            2. Company Listing ({companies.length})
          </button>
          <button
            type="button"
            onClick={() => navigateToPage('inspector')}
            className={`px-3 py-1.5 rounded-xs whitespace-nowrap shrink-0 ${
              activePage === 'inspector'
                ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                : 'text-slate-600'
            }`}
          >
            3. Inspector
          </button>
        </div>
      </div>

      {/* Main Workspace Container — Renders ONLY the Active Page */}
      <main className="max-w-[1440px] w-full mx-auto px-6 py-6 flex-1">
        {/* PAGE 1: Inputs & Resume Setup */}
        {activePage === 'setup' && (
          <div className="space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 pb-5">
              <div className="space-y-1">
                <div className="text-xs font-medium text-blue-600">
                  Page 1 of 3 — Campaign Setup &amp; Candidate Resume
                </div>
                <h1
                  className="text-2xl font-bold text-slate-900 font-display tracking-tight"
                  style={{ textWrap: 'balance' }}
                >
                  Inputs &amp; Resume Configuration
                </h1>
                <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
                  Import your 11-column company spreadsheet, configure your Gmail account and optional Target Title (such as <strong>Internship</strong>), and upload your original resume (<span className="font-mono text-slate-800">{resume.fileName || 'Resume'}</span>) with embedded PDF links preserved.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => navigateToPage('listing')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Go to Company Listing ({companies.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <SetupPanel
              companies={companies}
              onUpdateCompanies={(newList) => {
                setCompanies(newList);
                if (newList.length > 0) {
                  setSelectedCompanyId(newList[0].id);
                }
              }}
              resume={resume}
              onUpdateResume={setResume}
              targetGmailAccount={targetGmailAccount}
              onUpdateTargetGmailAccount={setTargetGmailAccount}
              targetRoleTitle={targetRoleTitle}
              onUpdateTargetRoleTitle={setTargetRoleTitle}
              minimalProjectDescription={minimalProjectDescription}
              onUpdateMinimalProjectDescription={setMinimalProjectDescription}
              isGoogleAuthenticated={!needsAuth}
              onRequireGoogleAuth={handleGoogleLogin}
            />
          </div>
        )}

        {/* PAGE 2: Company Listing (Dedicated Full-Width Page) */}
        {activePage === 'listing' && (
          <div className="space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 pb-5">
              <div className="space-y-1">
                <div className="text-xs font-medium text-blue-600">
                  Page 2 of 3 — Company Listing &amp; Research Queue
                </div>
                <h1
                  className="text-2xl font-bold text-slate-900 font-display tracking-tight"
                  style={{ textWrap: 'balance' }}
                >
                  Company Listing ({companies.length} Companies)
                </h1>
                <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
                  Review your loaded companies, run website research, or click any row to open its full research report, matched openings, and email draft on Page 3.
                </p>
              </div>

              {/* Primary Batch Action Controls */}
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => navigateToPage('setup')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Inputs &amp; Resume</span>
                </button>

                <button
                  type="button"
                  onClick={handleResearchAllCompanies}
                  disabled={isBatchResearching || companies.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isBatchResearching ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isBatchResearching
                      ? 'Researching Companies...'
                      : `Study & Match All (${companies.length})`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    handleRequestSaveToGmail(readyForDraftCompanies)
                  }
                  disabled={readyForDraftCompanies.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>
                    Save All Ready to Gmail Drafts ({readyForDraftCompanies.length})
                  </span>
                </button>
              </div>
            </div>

            {/* 4-Column Metric Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="border border-slate-200 bg-white p-4 rounded-lg">
                <div className="text-xs text-slate-500">
                  Spreadsheet Companies
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {stats.total}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  11-column schema loaded
                </div>
              </div>

              <div className="border border-slate-200 bg-white p-4 rounded-lg">
                <div className="text-xs text-slate-500">
                  Websites Studied &amp; Drafted
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {stats.researched} / {stats.total}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  About &amp; Career pages analyzed
                </div>
              </div>

              <div className="border border-slate-200 bg-white p-4 rounded-lg">
                <div className="text-xs text-slate-500">
                  Matching Jobs Ready to Apply
                </div>
                <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
                  {stats.roleMatches}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Direct application kit &amp; portal links
                </div>
              </div>

              <div className="border border-slate-200 bg-white p-4 rounded-lg">
                <div className="text-xs text-slate-500">
                  Staged in Gmail Drafts (+ Resume)
                </div>
                <div className="text-2xl font-bold text-blue-600 font-mono tabular-nums mt-1">
                  {stats.savedDrafts}
                </div>
                <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1 truncate">
                  <Paperclip className="h-3 w-3 text-blue-600 shrink-0" />
                  <span className="truncate">
                    {resume.fileName || 'Original resume attached'}
                  </span>
                </div>
              </div>
            </div>

            {/* Full-Width Paginated Company Spreadsheet Table */}
            <div className="border border-slate-200 bg-white rounded-lg overflow-hidden">
              {/* Table Toolbar */}
              <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[240px]">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter by company, founder, sector, sub-sector, YC batch..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                </div>

                {/* Interactive segmented filter controls */}
                <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('all')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    All ({companies.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('idle')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === 'idle'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Unresearched
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('ready')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === 'ready'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Email Ready
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('draft_saved')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === 'draft_saved'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    In Gmail Drafts
                  </button>
                </div>
              </div>

              {/* Table Data Grid */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                      <th className="py-2.5 px-4 whitespace-nowrap">Company</th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Founders &amp; Email ID
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Sector &amp; Sub-sector
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Batch / Stage / Info
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Career Match &amp; Draft Status
                      </th>
                      <th className="py-2.5 px-4 text-right whitespace-nowrap">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {paginatedCompanies.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-12 px-4 text-center text-slate-500"
                        >
                          No companies match the current filter. Go to Inputs &amp; Resume to upload a CSV/Excel spreadsheet or reset the filter.
                        </td>
                      </tr>
                    ) : (
                      paginatedCompanies.map((item) => {
                        const isSelected = item.id === selectedCompanyId;
                        const firstMatchedJob =
                          item.research?.matchedOpenings?.[0];

                        return (
                          <tr
                            key={item.id}
                            onClick={() => {
                              setSelectedCompanyId(item.id);
                              navigateToPage('inspector');
                            }}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-blue-50/70'
                                : 'hover:bg-slate-50/90'
                            }`}
                          >
                            {/* Column 1: Company + Website + Status */}
                            <td className="py-3 px-4 align-top">
                              <div className="font-semibold text-slate-900">
                                {item.company}
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                                {item.website ? (
                                  <a
                                    href={
                                      item.website.startsWith('http')
                                        ? item.website
                                        : `https://${item.website}`
                                    }
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="hover:text-blue-600 inline-flex items-center gap-0.5 truncate max-w-[180px]"
                                  >
                                    <span>
                                      {item.website.replace(/^https?:\/\//, '')}
                                    </span>
                                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                  </a>
                                ) : (
                                  <span>No website</span>
                                )}
                                {item.companyStatus && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{item.companyStatus}</span>
                                  </>
                                )}
                              </div>
                            </td>

                            {/* Column 2: Founders & Email ID */}
                            <td className="py-3 px-4 align-top">
                              <div className="text-slate-800 truncate max-w-[200px]">
                                {item.founders || '—'}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500 truncate max-w-[200px] mt-0.5">
                                {item.emailId || '—'}
                              </div>
                            </td>

                            {/* Column 3: Sector & Sub-sector */}
                            <td className="py-3 px-4 align-top">
                              <div className="text-slate-800 font-medium">
                                {item.sector || '—'}
                              </div>
                              <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                                {item.subSector || '—'}
                              </div>
                            </td>

                            {/* Column 4: Founded, YC Batch, Funding / Stage, Source */}
                            <td className="py-3 px-4 align-top">
                              <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-700 font-mono tabular-nums">
                                {item.ycBatch && <span>YC {item.ycBatch}</span>}
                                {item.fundingStage && (
                                  <>
                                    {item.ycBatch && (
                                      <span aria-hidden="true">·</span>
                                    )}
                                    <span className="font-sans">
                                      {item.fundingStage}
                                    </span>
                                  </>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                                {item.founded ? `Est. ${item.founded}` : ''}
                                {item.founded && item.source ? ' · ' : ''}
                                {item.source ? item.source : ''}
                              </div>
                            </td>

                            {/* Column 5: Research & Career Match Status */}
                            <td className="py-3 px-4 align-top">
                              {item.status === 'idle' && (
                                <span className="inline-flex items-center gap-1 text-slate-500">
                                  <Clock className="h-3.5 w-3.5" />
                                  <span>Pending Study</span>
                                </span>
                              )}
                              {item.status === 'researching' && (
                                <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  <span>Studying Site...</span>
                                </span>
                              )}
                              {item.status === 'ready' && (
                                <div className="space-y-0.5">
                                  <div className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>Email + Resume Ready</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                    <Briefcase className="h-3 w-3" />
                                    <span>
                                      {item.research?.matchStatus ===
                                      'MATCH_FOUND'
                                        ? `${
                                            item.research.matchedOpenings
                                              ?.length || 1
                                          } Job Match(es)`
                                        : 'Profile Alignment Pitch'}
                                    </span>
                                  </div>
                                </div>
                              )}
                              {item.status === 'draft_saved' && (
                                <div className="space-y-0.5">
                                  <div className="inline-flex items-center gap-1 text-blue-700 font-semibold">
                                    <Mail className="h-3.5 w-3.5" />
                                    <span>In Gmail Drafts</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                    <Paperclip className="h-2.5 w-2.5" />
                                    <span>Resume attached</span>
                                  </div>
                                </div>
                              )}
                              {item.status === 'error' && (
                                <span className="inline-flex items-center gap-1 text-red-600">
                                  <AlertCircle className="h-3.5 w-3.5" />
                                  <span>Failed</span>
                                </span>
                              )}
                            </td>

                            {/* Column 6: Quick Row Actions */}
                            <td
                              className="py-3 px-4 align-top text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedCompanyId(item.id);
                                    navigateToPage('inspector');
                                  }}
                                  className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-xs hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
                                >
                                  Open Inspector
                                </button>
                                {!item.research ? (
                                  <button
                                    type="button"
                                    onClick={() => handleRunResearch(item)}
                                    disabled={item.status === 'researching'}
                                    className="px-2.5 py-1 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-300 rounded-xs hover:bg-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                                  >
                                    Study &amp; Write
                                  </button>
                                ) : item.research.matchStatus ===
                                    'MATCH_FOUND' &&
                                  firstMatchedJob &&
                                  item.status !== 'draft_saved' ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleApplyToMatchingJob(
                                        item,
                                        firstMatchedJob,
                                        'email_draft'
                                      )
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-emerald-600 rounded-xs hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
                                    title={`Apply for ${firstMatchedJob.title}`}
                                  >
                                    <Send className="h-3 w-3" />
                                    <span>Apply Now</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRequestSaveToGmail([item])
                                    }
                                    className="px-2.5 py-1 text-xs font-medium text-white bg-blue-600 rounded-xs hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
                                  >
                                    {item.status === 'draft_saved'
                                      ? 'Update Draft'
                                      : 'Save Draft'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCompany(item.id)}
                                  className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                                  title="Remove company row"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Table Pagination Bar */}
              {filteredCompanies.length > 0 && (
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 text-slate-600">
                    <span className="tabular-nums">
                      Showing{' '}
                      <strong className="text-slate-900">
                        {(safeCurrentPage - 1) * pageSize + 1}
                      </strong>
                      –
                      <strong className="text-slate-900">
                        {Math.min(
                          safeCurrentPage * pageSize,
                          filteredCompanies.length
                        )}
                      </strong>{' '}
                      of{' '}
                      <strong className="text-slate-900">
                        {filteredCompanies.length}
                      </strong>{' '}
                      companies
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-slate-500">
                      <span>Per page:</span>
                      <select
                        value={pageSize}
                        onChange={(e) => setPageSize(Number(e.target.value))}
                        className="px-2 py-1 text-xs bg-white border border-slate-300 rounded-xs text-slate-800 focus:outline-none focus:border-blue-600"
                      >
                        <option value={10}>10</option>
                        <option value={25}>25</option>
                        <option value={50}>50</option>
                      </select>
                    </label>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setCurrentPage((p) => Math.max(1, p - 1))
                      }
                      disabled={safeCurrentPage <= 1}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-xs hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>Prev</span>
                    </button>

                    {pageNumbers.map((pageNum, idx) =>
                      pageNum === 'ellipsis' ? (
                        <span
                          key={`ellipsis-${idx}`}
                          className="px-1.5 text-slate-400 select-none"
                        >
                          ...
                        </span>
                      ) : (
                        <button
                          key={pageNum}
                          type="button"
                          onClick={() => setCurrentPage(pageNum)}
                          className={`min-w-[28px] px-2 py-1 text-xs font-medium rounded-xs border transition-colors tabular-nums ${
                            pageNum === safeCurrentPage
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {pageNum}
                        </button>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setCurrentPage((p) => Math.min(totalPages, p + 1))
                      }
                      disabled={safeCurrentPage >= totalPages}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-xs hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <span>Next</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* PAGE 3: Job & Draft Inspector (Dedicated Page) */}
        {activePage === 'inspector' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="text-xs font-medium text-blue-600">
                  Page 3 of 3 — Job Match &amp; Gmail Draft Inspector
                </div>
                <h1 className="text-xl font-bold text-slate-900 font-display tracking-tight">
                  {selectedCompany
                    ? `${selectedCompany.company} — Research & Outreach Draft`
                    : 'Select a Company to Inspect'}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {companies.length > 0 && (
                  <select
                    aria-label="Switch selected company"
                    value={selectedCompanyId || ''}
                    onChange={(e) => setSelectedCompanyId(e.target.value)}
                    className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-600 max-w-[220px]"
                  >
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.company}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => navigateToPage('listing')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Back to Company Listing</span>
                </button>
              </div>
            </div>

            <ResearchInspector
              company={selectedCompany}
              resume={resume}
              targetGmailAccount={targetGmailAccount || user?.email || ''}
              targetRoleTitle={targetRoleTitle}
              minimalProjectDescription={minimalProjectDescription}
              onUpdateMinimalProjectDescription={setMinimalProjectDescription}
              onRunResearch={handleRunResearch}
              onUpdateDraftFields={handleUpdateDraftFields}
              onRequestSaveToGmail={(c) => handleRequestSaveToGmail([c])}
              onApplyToMatchingJob={handleApplyToMatchingJob}
            />
          </div>
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-white px-6 py-4 text-xs text-slate-500">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <span>
            CareerPulse — Startup About &amp; Career Page Analyzer, Job Application Assistant, and Gmail Draft Composer
          </span>
          <span>
            Target Gmail Account:{' '}
            <span className="font-mono">
              {targetGmailAccount || user?.email || 'Not configured'}
            </span>
          </span>
        </div>
      </footer>

      {/* Explicit Confirmation Modal before creating Gmail Drafts */}
      <ConfirmDraftModal
        isOpen={confirmModalCompanies.length > 0}
        onClose={() => {
          setConfirmModalCompanies([]);
          setDraftModalError(null);
        }}
        onConfirm={handleConfirmCreateDrafts}
        isSubmitting={isSavingDrafts}
        companies={confirmModalCompanies}
        targetAccountEmail={
          targetGmailAccount || user?.email || 'your connected Gmail account'
        }
        resume={resume}
        errorMessage={draftModalError}
      />
    </div>
  );
}
