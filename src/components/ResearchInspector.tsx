import React, { useState } from 'react';
import {
  ExternalLink,
  Mail,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Globe,
  Briefcase,
  Sparkles,
  Copy,
  Check,
  Paperclip,
  Send,
  FileCheck,
  AlignLeft,
  Eye,
  Edit3,
} from 'lucide-react';
import { CompanyRow, MatchedOpening, ResumeProfile } from '../types';
import {
  formatEmailBodyPlainText,
  sanitizeEmailSubject,
  parseFormattedEmailBlocks,
  extractPhoneFromText,
} from '../services/googleWorkspace';
import { isValidPdfBase64 } from '../utils/resumeFileStore';

interface ResearchInspectorProps {
  company: CompanyRow | null;
  resume: ResumeProfile;
  targetGmailAccount: string;
  targetRoleTitle: string;
  minimalProjectDescription: boolean;
  onUpdateMinimalProjectDescription: (enabled: boolean) => void;
  onRunResearch: (company: CompanyRow) => void;
  onUpdateDraftFields: (
    companyId: string,
    updates: { emailId?: string; emailSubject?: string; emailBody?: string }
  ) => void;
  onRequestSaveToGmail: (company: CompanyRow) => void;
  onApplyToMatchingJob: (
    company: CompanyRow,
    job: MatchedOpening,
    mode: 'email_draft' | 'copy_packet'
  ) => void;
}

export const ResearchInspector: React.FC<ResearchInspectorProps> = ({
  company,
  resume,
  targetGmailAccount,
  targetRoleTitle,
  minimalProjectDescription,
  onUpdateMinimalProjectDescription,
  onRunResearch,
  onUpdateDraftFields,
  onRequestSaveToGmail,
  onApplyToMatchingJob,
}) => {
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [expandedJobIdx, setExpandedJobIdx] = useState<number | null>(0);
  const [bodyViewMode, setBodyViewMode] = useState<'edit' | 'preview'>('edit');

  if (!company) {
    return (
      <aside className="border border-slate-200 bg-white rounded-lg p-6 flex flex-col items-center justify-center text-center min-h-[520px]">
        <Globe className="h-8 w-8 text-slate-300 mb-3" />
        <h3 className="text-sm font-semibold text-slate-900">
          Select a Company Row to Inspect
        </h3>
        <p className="text-xs text-slate-500 max-w-xs mt-1 leading-relaxed">
          Click any company in the spreadsheet table to study its About page, inspect Career page openings against your resume, apply to matching jobs, and stage your Gmail draft with your original resume attached.
        </p>
      </aside>
    );
  }

  const isResearching = company.status === 'researching';
  const research = company.research;
  const attachmentFileName =
    resume.fileName ||
    `${(resume.candidateName || 'Candidate').replace(/\s+/g, '_')}_Resume.txt`;

  const handleCopy = (text: string, fieldKey: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(fieldKey);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const formatContext = {
    candidateName: resume.candidateName || '',
    candidateEmail: targetGmailAccount || resume.email || '',
    candidatePhone:
      resume.phone?.trim() ||
      extractPhoneFromText(resume.fullExtractedText) ||
      '',
    companyName: company.company || '',
    founders: company.founders || '',
  };

  const handleAutoFormatBody = () => {
    if (!research) return;
    const formatted = formatEmailBodyPlainText(
      research.emailBody,
      formatContext
    );
    const cleanedSubject = sanitizeEmailSubject(research.emailSubject);
    onUpdateDraftFields(company.id, {
      emailSubject: cleanedSubject,
      emailBody: formatted,
    });
    setCopiedField('formatted');
    setTimeout(() => setCopiedField(null), 2000);
  };

  const formattedBodyText = research
    ? formatEmailBodyPlainText(research.emailBody, formatContext)
    : '';
  const formattedBlocks = research
    ? parseFormattedEmailBlocks(research.emailBody, formatContext)
    : [];

  return (
    <aside className="border border-slate-200 bg-white rounded-lg overflow-hidden flex flex-col">
      {/* Header */}
      <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900 truncate">
              {company.company}
            </h2>
            {company.website && (
              <a
                href={
                  company.website.startsWith('http')
                    ? company.website
                    : `https://${company.website}`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="text-slate-400 hover:text-blue-600 transition-colors shrink-0"
                title={`Open ${company.website}`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
          {/* Clean unboxed metadata with typographic separators */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1">
            {company.sector && <span>{company.sector}</span>}
            {company.subSector && (
              <>
                <span aria-hidden="true">·</span>
                <span>{company.subSector}</span>
              </>
            )}
            {company.ycBatch && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">YC {company.ycBatch}</span>
              </>
            )}
            {company.fundingStage && (
              <>
                <span aria-hidden="true">·</span>
                <span>{company.fundingStage}</span>
              </>
            )}
            {company.founded && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">Est. {company.founded}</span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onRunResearch(company)}
          disabled={isResearching}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          {isResearching ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span>
            {isResearching
              ? 'Studying Website...'
              : research
              ? 'Re-Study & Regenerate'
              : 'Study Website & Write Email'}
          </span>
        </button>
      </div>

      {/* Body */}
      <div className="p-5 space-y-5 flex-1 overflow-y-auto">
        {company.status === 'error' && (
          <div className="flex items-start gap-2.5 text-xs text-red-700 bg-red-50 border border-red-200 p-3.5 rounded-md">
            <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Research Error</div>
              <p className="mt-0.5">{company.errorMessage}</p>
            </div>
          </div>
        )}

        {isResearching && (
          <div className="border border-slate-200 bg-slate-50/70 p-6 rounded-md space-y-3">
            <div className="flex items-center gap-2.5 text-xs font-medium text-blue-700">
              <RefreshCw className="h-4 w-4 animate-spin" />
              <span>
                Visiting {company.website || company.company} About &amp; Careers pages, finding matching jobs, and preparing application &amp; email...
              </span>
            </div>
            <div className="space-y-2 pt-2">
              <div className="h-3 bg-slate-200 rounded-xs w-3/4 animate-pulse" />
              <div className="h-3 bg-slate-200 rounded-xs w-full animate-pulse" />
              <div className="h-3 bg-slate-200 rounded-xs w-5/6 animate-pulse" />
            </div>
          </div>
        )}

        {!isResearching && !research && (
          <div className="border border-slate-200 bg-slate-50/50 p-6 rounded-md text-center space-y-3">
            <p className="text-xs text-slate-600 leading-relaxed max-w-md mx-auto">
              Ready to analyze <span className="font-semibold text-slate-900">{company.company}</span>. CareerPulse will crawl their About page to understand what the company builds and needs, inspect their Careers page for openings matching your resume, prepare a job application packet for matching roles, and compose a tailored email draft with your original resume attached.
            </p>
            <button
              type="button"
              onClick={() => onRunResearch(company)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Start Deep Research &amp; Write Email</span>
            </button>
          </div>
        )}

        {research && (
          <div className="space-y-5">
            {/* Step 3: About Page & Company Needs Summary */}
            <div className="space-y-2 border-b border-slate-200 pb-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  01. Company Profile &amp; About Page Insights
                </h3>
                <span className="text-xs text-slate-500">
                  Founders: {company.founders || 'Founding Team'}
                </span>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed">
                {research.aboutSummary}
              </p>
              {research.companyNeeds && research.companyNeeds.length > 0 && (
                <div className="pt-1.5">
                  <div className="text-xs font-medium text-slate-500 mb-1">
                    Identified Product &amp; Engineering Needs:
                  </div>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside">
                    {research.companyNeeds.map((need, i) => (
                      <li key={i}>{need}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Step 4 & 5: Careers Page Verification, Matching Job Application Assistant & Resume Alignment */}
            <div className="space-y-3 border-b border-slate-200 pb-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  02. Career Page &amp; Matching Job Applications
                </h3>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-medium ${
                    research.matchStatus === 'MATCH_FOUND'
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  <Briefcase className="h-3.5 w-3.5" />
                  <span>
                    {research.matchStatus === 'MATCH_FOUND'
                      ? `${research.matchedOpenings?.length || 1} Matching Role(s) Found`
                      : 'No Open Role Match — Profile Alignment Pitch'}
                  </span>
                </span>
              </div>

              <p className="text-xs text-slate-700 leading-relaxed">
                {research.careersAnalysis}
              </p>

              {/* Matching Job Openings with Direct Application Workflow */}
              {research.matchedOpenings && research.matchedOpenings.length > 0 && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">
                      Apply to Matching Career Page Openings:
                    </span>
                    {research.careersPageUrl && (
                      <a
                        href={research.careersPageUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                      >
                        <span>Open Careers Page</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {research.matchedOpenings.map((job, idx) => {
                    const isApplied = (company.appliedJobs || []).includes(
                      job.title
                    );
                    const portalUrl =
                      job.applyUrl ||
                      research.careersPageUrl ||
                      company.website;
                    const isExpanded = expandedJobIdx === idx;

                    return (
                      <div
                        key={idx}
                        className="border border-slate-200 bg-slate-50/80 p-3.5 rounded-md space-y-2.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-900 flex items-center gap-2">
                              <span>{job.title}</span>
                              {isApplied && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                                  <FileCheck className="h-3 w-3" />
                                  <span>Application Staged</span>
                                </span>
                              )}
                            </div>
                            {job.locationOrType && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {job.locationOrType}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedJobIdx(isExpanded ? null : idx)
                            }
                            className="text-[11px] text-blue-600 hover:underline whitespace-nowrap shrink-0"
                          >
                            {isExpanded
                              ? 'Hide Application Kit'
                              : 'View Application Kit'}
                          </button>
                        </div>

                        <p className="text-slate-600 leading-relaxed">
                          {job.matchReason}
                        </p>

                        {/* Action Buttons to Apply for the Matching Job */}
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() =>
                              onApplyToMatchingJob(
                                company,
                                job,
                                'email_draft'
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-xs hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
                          >
                            <Send className="h-3 w-3" />
                            <span>
                              Apply via Gmail Draft (+ Resume Attached)
                            </span>
                          </button>

                          {portalUrl && (
                            <a
                              href={
                                portalUrl.startsWith('http')
                                  ? portalUrl
                                  : `https://${portalUrl}`
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() =>
                                onApplyToMatchingJob(
                                  company,
                                  job,
                                  'copy_packet'
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-xs hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                            >
                              <span>Copy Cover Note &amp; Open Job Portal</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>

                        {isExpanded && job.tailoredCoverNote && (
                          <div className="pt-2 border-t border-slate-200 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-slate-500">
                              <span>
                                Tailored Application Cover Note (Ready for Portal or Email):
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(
                                    formatEmailBodyPlainText(
                                      job.tailoredCoverNote || ''
                                    ),
                                    `job-note-${idx}`
                                  )
                                }
                                className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                              >
                                {copiedField === `job-note-${idx}` ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>Copy Note</span>
                                  </>
                                )}
                              </button>
                            </div>
                            <div className="p-2.5 bg-white border border-slate-200 rounded-xs text-[11px] text-slate-700 whitespace-pre-wrap leading-relaxed">
                              {formatEmailBodyPlainText(job.tailoredCoverNote)}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {research.alignmentPoints && research.alignmentPoints.length > 0 && (
                <div className="pt-1">
                  <div className="text-xs font-medium text-slate-500 mb-1">
                    Why Your Resume Is Suitable for {company.company}:
                  </div>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside">
                    {research.alignmentPoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Verified Crawled & Grounding Sources */}
              {((research.crawledPages && research.crawledPages.length > 0) ||
                (research.groundingUrls &&
                  research.groundingUrls.length > 0)) && (
                <div className="pt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                  <span className="font-medium text-slate-600">
                    Inspected Pages:
                  </span>
                  {research.crawledPages?.map((p, i) => (
                    <a
                      key={`crawl-${i}`}
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-blue-600 underline decoration-slate-300"
                    >
                      {p.label}
                    </a>
                  ))}
                  {research.groundingUrls?.slice(0, 3).map((g, i) => (
                    <a
                      key={`ground-${i}`}
                      href={g.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-blue-600 underline decoration-slate-300 truncate max-w-[180px]"
                    >
                      {g.title}
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Step 5 & 6: Editable Email Composer & Save to Gmail Drafts with Original Resume Attached */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  03. Tailored Outreach / Job Application Email Composer
                </h3>
                {company.status === 'draft_saved' && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Saved in Gmail Drafts</span>
                  </span>
                )}
              </div>

              {/* Original Resume Attachment Banner */}
              <div className="flex flex-wrap items-center justify-between gap-2 border border-blue-200 bg-blue-50/60 px-3 py-2 rounded-md text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Paperclip className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                  <span className="text-slate-700">Attached Original Resume:</span>
                  <span className="font-mono font-semibold text-slate-900 truncate">
                    {attachmentFileName}
                  </span>
                </div>
                <span className="text-[11px] text-blue-700 shrink-0">
                  {attachmentFileName.toLowerCase().endsWith('.pdf') &&
                  isValidPdfBase64(resume.originalFileBase64)
                    ? 'Original PDF binary · Links preserved'
                    : 'Formatted HTML + Plain Text MIME'}
                </span>
              </div>

              {/* Quick Minimal Project Description toggle before regenerating */}
              <label className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 px-3 py-2 rounded-md cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={minimalProjectDescription}
                  onChange={(e) =>
                    onUpdateMinimalProjectDescription(e.target.checked)
                  }
                  className="h-3.5 w-3.5 rounded-xs border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span>
                  Minimal project descriptions (click{' '}
                  <strong>Re-Study &amp; Regenerate</strong> above to apply)
                </span>
              </label>

              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Recipient Email ID (To)
                  </label>
                  <input
                    type="email"
                    value={company.emailId}
                    onChange={(e) =>
                      onUpdateDraftFields(company.id, {
                        emailId: e.target.value,
                      })
                    }
                    placeholder="founders@company.com"
                    className="w-full px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 focus:bg-white"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-600">
                      Subject Line
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(research.emailSubject, 'subject')
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900"
                    >
                      {copiedField === 'subject' ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-600" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>Copy Subject</span>
                        </>
                      )}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={research.emailSubject}
                    onChange={(e) =>
                      onUpdateDraftFields(company.id, {
                        emailSubject: e.target.value,
                      })
                    }
                    className="w-full px-3 py-1.5 text-xs font-medium text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 focus:bg-white"
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label className="block text-xs font-medium text-slate-600">
                      Email Body (Formatted with Paragraphs &amp; Bullets)
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleAutoFormatBody}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-xs hover:bg-blue-100 transition-colors"
                        title="Normalize paragraph spacing, greeting, bullet points, and sign-off"
                      >
                        {copiedField === 'formatted' ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span>Formatted</span>
                          </>
                        ) : (
                          <>
                            <AlignLeft className="h-3 w-3" />
                            <span>Auto-Format Body</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setBodyViewMode(
                            bodyViewMode === 'edit' ? 'preview' : 'edit'
                          )
                        }
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-xs hover:bg-slate-200 transition-colors"
                      >
                        {bodyViewMode === 'edit' ? (
                          <>
                            <Eye className="h-3 w-3" />
                            <span>Formatted Preview</span>
                          </>
                        ) : (
                          <>
                            <Edit3 className="h-3 w-3" />
                            <span>Edit Text</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          handleCopy(formattedBodyText, 'body')
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900"
                      >
                        {copiedField === 'body' ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy Body</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {bodyViewMode === 'edit' ? (
                    <textarea
                      rows={13}
                      value={research.emailBody}
                      onChange={(e) =>
                        onUpdateDraftFields(company.id, {
                          emailBody: e.target.value,
                        })
                      }
                      className="w-full p-3.5 text-xs text-slate-800 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 focus:bg-white leading-relaxed font-sans whitespace-pre-wrap"
                    />
                  ) : (
                    <div className="w-full p-4 text-xs text-slate-800 bg-white border border-slate-300 rounded-md space-y-3 leading-relaxed font-sans">
                      {formattedBlocks.map((block, bIdx) => {
                        if (block.type === 'bullets') {
                          return (
                            <ul
                              key={bIdx}
                              className="list-disc pl-5 space-y-1.5 text-slate-800"
                            >
                              {block.lines.map((line, lIdx) => (
                                <li key={lIdx}>{line}</li>
                              ))}
                            </ul>
                          );
                        }

                        return (
                          <p
                            key={bIdx}
                            className="whitespace-pre-line text-slate-800"
                          >
                            {block.lines.join('\n')}
                          </p>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200">
                <div className="text-xs text-slate-500">
                  Target Gmail Draft Box:{' '}
                  <span className="font-mono text-slate-800">
                    {targetGmailAccount || 'Connected Gmail Account'}
                  </span>
                  {targetRoleTitle && (
                    <span className="ml-2 text-slate-500">
                      · Target Role: <strong className="text-slate-700">{targetRoleTitle}</strong>
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onRequestSaveToGmail(company)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>
                    {company.status === 'draft_saved'
                      ? 'Save Updated Draft (+ Resume)'
                      : 'Put Email + Resume in Gmail Drafts'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
