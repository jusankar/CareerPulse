import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Mail,
  Paperclip,
  X,
  Download,
} from 'lucide-react';
import { CompanyRow, ResumeProfile } from '../types';
import {
  sanitizeRecipientEmail,
  formatEmailBodyPlainText,
  sanitizeEmailSubject,
  extractPhoneFromText,
} from '../services/googleWorkspace';
import {
  base64ToBlob,
  formatFileSize,
  isValidPdfBase64,
} from '../utils/resumeFileStore';

interface ConfirmDraftModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isSubmitting: boolean;
  companies: CompanyRow[];
  targetAccountEmail: string;
  resume: ResumeProfile;
  errorMessage?: string | null;
}

export const ConfirmDraftModal: React.FC<ConfirmDraftModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  isSubmitting,
  companies,
  targetAccountEmail,
  resume,
  errorMessage,
}) => {
  if (!isOpen || companies.length === 0) return null;

  const isBulk = companies.length > 1;
  const first = companies[0];
  const attachmentName =
    resume.fileName ||
    `${(resume.candidateName || 'Candidate').replace(/\s+/g, '_')}_Resume.txt`;
  const isPdfName = attachmentName.toLowerCase().endsWith('.pdf');
  const hasOriginalPdfBinary =
    isPdfName && isValidPdfBase64(resume.originalFileBase64);
  const missingPdfBinary = isPdfName && !hasOriginalPdfBinary;

  const handleDownloadVerifyResume = () => {
    if (!resume.originalFileBase64) return;
    const blob = base64ToBlob(
      resume.originalFileBase64,
      resume.originalFileMimeType ||
        (isPdfName ? 'application/pdf' : 'application/octet-stream')
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachmentName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-draft-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] flex flex-col border border-slate-200 bg-white shadow-xl rounded-lg overflow-hidden">
        {/* Pinned Header */}
        <div className="shrink-0 flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Mail className="h-4 w-4 text-blue-600 shrink-0" />
            <h2
              id="confirm-draft-title"
              className="text-sm sm:text-base font-semibold text-slate-900 truncate"
            >
              {isBulk
                ? `Create ${companies.length} Gmail Drafts with Resume Attached?`
                : `Create Gmail Draft for ${first.company}?`}
            </h2>
          </div>
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="text-slate-400 hover:text-slate-600 transition-colors p-1 shrink-0"
            aria-label="Close confirmation dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Middle Content — Always fits inside viewport */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3.5 space-y-3 text-xs sm:text-sm text-slate-600">
          <p className="text-xs leading-relaxed">
            This will create{' '}
            <span className="font-semibold text-slate-900 tabular-nums">
              {companies.length}{' '}
              {companies.length === 1 ? 'draft email' : 'draft emails'}
            </span>{' '}
            inside{' '}
            <span className="font-mono text-xs text-slate-800">
              {targetAccountEmail}
            </span>{' '}
            Gmail Drafts with your original resume file attached.
          </p>

          {/* Original Resume Attachment Indicator */}
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border px-3 py-2 rounded-md text-xs ${
              missingPdfBinary
                ? 'border-amber-300 bg-amber-50'
                : 'border-blue-200 bg-blue-50/70'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Paperclip className="h-3.5 w-3.5 text-blue-600 shrink-0" />
              <span className="font-mono font-semibold text-slate-900 truncate">
                {attachmentName}
              </span>
              {resume.originalFileSizeBytes ? (
                <span className="text-[11px] text-slate-500 font-mono shrink-0">
                  ({formatFileSize(resume.originalFileSizeBytes)})
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`text-[11px] font-medium ${
                  missingPdfBinary ? 'text-amber-800' : 'text-blue-700'
                }`}
              >
                {hasOriginalPdfBinary
                  ? 'Original PDF · Links preserved'
                  : missingPdfBinary
                  ? 'Re-upload PDF to preserve links'
                  : 'Original file included'}
              </span>
              {resume.originalFileBase64 && (
                <button
                  type="button"
                  onClick={handleDownloadVerifyResume}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-xs hover:bg-slate-100"
                  title="Download the exact file that will be attached to verify links"
                >
                  <Download className="h-3 w-3" />
                  <span>Verify</span>
                </button>
              )}
            </div>
          </div>

          {!isBulk && first.research ? (
            <div className="border border-slate-200 bg-slate-50 p-3 rounded-md space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2 text-slate-500">
                <span>Recipient (To):</span>
                <span className="font-mono text-slate-900 truncate">
                  {sanitizeRecipientEmail(
                    first.emailId,
                    first.website || first.company
                  )}
                </span>
              </div>
              <div className="border-t border-slate-200 pt-2">
                <span className="text-slate-500 block mb-0.5">Subject:</span>
                <span className="font-medium text-slate-900">
                  {sanitizeEmailSubject(first.research.emailSubject)}
                </span>
              </div>
              <div className="border-t border-slate-200 pt-2">
                <span className="text-slate-500 block mb-1">
                  Formatted Email Body Preview:
                </span>
                <div className="max-h-36 overflow-y-auto bg-white border border-slate-200 rounded-xs p-2.5 text-slate-800 whitespace-pre-wrap leading-relaxed font-sans">
                  {formatEmailBodyPlainText(first.research.emailBody, {
                    candidateName: resume.candidateName,
                    candidateEmail: targetAccountEmail,
                    candidatePhone:
                      resume.phone?.trim() ||
                      extractPhoneFromText(resume.fullExtractedText) ||
                      '',
                    companyName: first.company,
                    founders: first.founders,
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 bg-slate-50 p-3 rounded-md max-h-40 overflow-y-auto space-y-2">
              {companies.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between text-xs border-b border-slate-200/70 last:border-none pb-1.5 last:pb-0"
                >
                  <span className="font-medium text-slate-900 truncate max-w-[180px]">
                    {c.company}
                  </span>
                  <span className="font-mono text-slate-500 truncate max-w-[220px]">
                    {sanitizeRecipientEmail(c.emailId, c.website || c.company)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {errorMessage && (
            <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 p-2.5 rounded-md">
              <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">Could Not Create Gmail Draft</div>
                <p>{errorMessage}</p>
              </div>
            </div>
          )}

          <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-100 border border-slate-200 p-2.5 rounded-md">
            <AlertCircle className="h-3.5 w-3.5 text-slate-600 shrink-0 mt-0.5" />
            <span>
              Clicking confirm will sign in if needed and save{' '}
              {isBulk ? 'these drafts' : 'this draft'} with your attached resume
              directly into your Gmail Drafts folder.
            </span>
          </div>
        </div>

        {/* Pinned Bottom Action Bar — Always Visible */}
        <div className="shrink-0 flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/80 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isSubmitting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>
              {isSubmitting
                ? 'Saving Draft & Attaching Resume...'
                : isBulk
                ? `Confirm & Save ${companies.length} Drafts`
                : 'Confirm & Save Draft with Resume'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
