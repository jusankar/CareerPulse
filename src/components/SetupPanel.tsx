import React, { useState } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  FileText,
  Upload,
  Check,
  RefreshCw,
  Plus,
  Sparkles,
  Link2,
  Paperclip,
  Mail,
  Briefcase,
  Download,
} from 'lucide-react';
import {
  CompanyRow,
  ResumeProfile,
  mapRawRowsToCompanies,
  map2DValuesToCompanies,
  SAMPLE_COMPANIES,
  DEFAULT_SAMPLE_RESUME,
} from '../types';
import {
  fetchSpreadsheetMetadata,
  fetchSpreadsheetRows,
  utf8ToBase64,
  extractPhoneFromText,
} from '../services/googleWorkspace';
import {
  arrayBufferToBase64,
  base64ToBlob,
  clearOriginalResumeBinary,
  formatFileSize,
  isValidPdfBase64,
  saveOriginalResumeBinary,
} from '../utils/resumeFileStore';

interface SetupDrawerProps {
  companies: CompanyRow[];
  onUpdateCompanies: (newCompanies: CompanyRow[]) => void;
  resume: ResumeProfile;
  onUpdateResume: (newResume: ResumeProfile) => void;
  targetGmailAccount: string;
  onUpdateTargetGmailAccount: (email: string) => void;
  targetRoleTitle: string;
  onUpdateTargetRoleTitle: (title: string) => void;
  minimalProjectDescription: boolean;
  onUpdateMinimalProjectDescription: (enabled: boolean) => void;
  isGoogleAuthenticated: boolean;
  onRequireGoogleAuth: () => void;
}

export const SetupPanel: React.FC<SetupDrawerProps> = ({
  companies,
  onUpdateCompanies,
  resume,
  onUpdateResume,
  targetGmailAccount,
  onUpdateTargetGmailAccount,
  targetRoleTitle,
  onUpdateTargetRoleTitle,
  minimalProjectDescription,
  onUpdateMinimalProjectDescription,
  isGoogleAuthenticated,
  onRequireGoogleAuth,
}) => {
  const [activeInputTab, setActiveInputTab] = useState<'spreadsheet' | 'resume'>('spreadsheet');
  const [sheetMode, setSheetMode] = useState<'upload' | 'gsheet' | 'manual'>('upload');

  // Google Sheets state
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [availableSheetTabs, setAvailableSheetTabs] = useState<string[]>([]);
  const [selectedSheetTab, setSelectedSheetTab] = useState('');
  const [sheetDocTitle, setSheetDocTitle] = useState('');
  const [isLoadingSheet, setIsLoadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  // Manual single row addition state
  const [manualCompany, setManualCompany] = useState({
    company: '',
    founders: '',
    emailId: '',
    sector: '',
    subSector: '',
    founded: '',
    ycBatch: '',
    fundingStage: '',
    companyStatus: 'Active',
    website: '',
    source: '',
  });

  // Resume state
  const [isParsingResume, setIsParsingResume] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [rawResumeText, setRawResumeText] = useState(resume.fullExtractedText);

  // Handle CSV / XLSX file upload
  const handleSpreadsheetFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSheetError(null);

    try {
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (ext === 'csv' || ext === 'tsv') {
        Papa.parse(file, {
          header: true,
          skipEmptyLines: true,
          complete: (results) => {
            const parsed = mapRawRowsToCompanies(
              results.data as Record<string, any>[]
            );
            if (parsed.length === 0) {
              setSheetError(
                'No valid company rows found. Ensure headers include Company, Founders, Email ID, Sector, Sub-sector, Website, etc.'
              );
              return;
            }
            onUpdateCompanies(parsed);
          },
          error: (err) => {
            setSheetError(`CSV parse error: ${err.message}`);
          },
        });
      } else {
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        const jsonRows = XLSX.utils.sheet_to_json<Record<string, any>>(worksheet);
        const parsed = mapRawRowsToCompanies(jsonRows);
        if (parsed.length === 0) {
          setSheetError(
            'No valid company rows found in the Excel sheet. Check column headers.'
          );
          return;
        }
        onUpdateCompanies(parsed);
      }
    } catch (err: any) {
      setSheetError(err?.message || 'Failed to read spreadsheet file.');
    }
  };

  // Handle Google Sheets metadata inspection (never hardcode "Sheet1")
  const handleInspectGoogleSheet = async () => {
    if (!sheetUrlInput.trim()) return;
    if (!isGoogleAuthenticated) {
      onRequireGoogleAuth();
      return;
    }

    setIsLoadingSheet(true);
    setSheetError(null);
    try {
      const meta = await fetchSpreadsheetMetadata(sheetUrlInput);
      setSheetDocTitle(meta.title);
      setAvailableSheetTabs(meta.sheetNames);
      if (meta.sheetNames.length > 0) {
        const firstTab = meta.sheetNames[0];
        setSelectedSheetTab(firstTab);
        const values = await fetchSpreadsheetRows(sheetUrlInput, firstTab);
        const mapped = map2DValuesToCompanies(values);
        if (mapped.length === 0) {
          setSheetError(
            `Loaded "${meta.title}" (${firstTab}), but found no rows matching the expected company columns.`
          );
        } else {
          onUpdateCompanies(mapped);
        }
      }
    } catch (err: any) {
      if (err?.message === 'AUTH_REQUIRED') {
        onRequireGoogleAuth();
      } else {
        setSheetError(err?.message || 'Failed to load Google Sheet.');
      }
    } finally {
      setIsLoadingSheet(false);
    }
  };

  const handleSelectSheetTab = async (tabName: string) => {
    setSelectedSheetTab(tabName);
    setIsLoadingSheet(true);
    setSheetError(null);
    try {
      const values = await fetchSpreadsheetRows(sheetUrlInput, tabName);
      const mapped = map2DValuesToCompanies(values);
      onUpdateCompanies(mapped);
    } catch (err: any) {
      setSheetError(err?.message || `Failed to load tab ${tabName}`);
    } finally {
      setIsLoadingSheet(false);
    }
  };

  const handleAddManualCompany = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCompany.company.trim()) return;
    const newRow: CompanyRow = {
      id: `manual-${Date.now()}`,
      ...manualCompany,
      status: 'idle',
    };
    onUpdateCompanies([newRow, ...companies]);
    setManualCompany({
      company: '',
      founders: '',
      emailId: '',
      sector: '',
      subSector: '',
      founded: '',
      ycBatch: '',
      fundingStage: '',
      companyStatus: 'Active',
      website: '',
      source: '',
    });
  };

  // Handle Resume File Upload (PDF, DOCX, TXT, MD, Image) and keep original binary for Gmail attachment
  const handleResumeFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsParsingResume(true);
    setResumeError(null);

    try {
      // Read the exact raw file bytes via ArrayBuffer so PDF interactive /Annot hyperlinks,
      // embedded fonts, and formatting remain 100% bit-for-bit identical when attached to Gmail.
      const rawBuffer = await file.arrayBuffer();
      const base64Data = arrayBufferToBase64(rawBuffer);

      const mimeType =
        file.type ||
        (file.name.toLowerCase().endsWith('.pdf')
          ? 'application/pdf'
          : file.name.toLowerCase().endsWith('.docx')
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'text/plain');

      // Persist lossless binary in IndexedDB so large PDFs are never dropped by localStorage quota
      await saveOriginalResumeBinary({
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
        base64Data,
        savedAt: new Date().toISOString(),
      });

      if (
        file.type === 'text/plain' ||
        file.name.toLowerCase().endsWith('.txt') ||
        file.name.toLowerCase().endsWith('.md')
      ) {
        const text = await file.text();
        setRawResumeText(text);
        const res = await fetch('/api/parse-resume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rawText: text }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Resume parse failed');
        if (data.email && !targetGmailAccount) {
          onUpdateTargetGmailAccount(data.email);
        }
        onUpdateResume({
          ...data,
          fileName: file.name,
          originalFileBase64: base64Data,
          originalFileMimeType: mimeType,
          originalFileSizeBytes: file.size,
        });
      } else {
        const res = await fetch('/api/parse-resume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base64Data,
            mimeType,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to parse resume file');
        setRawResumeText(data.fullExtractedText || '');
        if (data.email && !targetGmailAccount) {
          onUpdateTargetGmailAccount(data.email);
        }
        onUpdateResume({
          ...data,
          fileName: file.name,
          originalFileBase64: base64Data,
          originalFileMimeType: mimeType,
          originalFileSizeBytes: file.size,
        });
      }
    } catch (err: any) {
      setResumeError(err?.message || 'Could not parse resume file.');
    } finally {
      setIsParsingResume(false);
    }
  };

  const handleAnalyzeRawResumeText = async () => {
    if (!rawResumeText.trim()) return;
    setIsParsingResume(true);
    setResumeError(null);
    try {
      const res = await fetch('/api/parse-resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: rawResumeText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to parse resume text');
      if (data.email && !targetGmailAccount) {
        onUpdateTargetGmailAccount(data.email);
      }
      onUpdateResume({
        ...data,
        fileName:
          resume.fileName ||
          `${(data.candidateName || 'Candidate').replace(/\s+/g, '_')}_Resume.txt`,
        originalFileBase64:
          resume.originalFileBase64 || utf8ToBase64(rawResumeText),
        originalFileMimeType: resume.originalFileMimeType || 'text/plain',
        originalFileSizeBytes: resume.originalFileSizeBytes,
      });
    } catch (err: any) {
      setResumeError(err?.message || 'Failed to extract structured resume.');
    } finally {
      setIsParsingResume(false);
    }
  };

  const handleVerifyDownloadResume = () => {
    if (!resume.originalFileBase64) return;
    const filename = resume.fileName || 'Resume.pdf';
    const blob = base64ToBlob(
      resume.originalFileBase64,
      resume.originalFileMimeType ||
        (filename.toLowerCase().endsWith('.pdf')
          ? 'application/pdf'
          : 'application/octet-stream')
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadTemplateCsv = () => {
    const headers = [
      'Company',
      'Founders',
      'Email ID',
      'Sector',
      'Sub-sector',
      'Founded',
      'YC Batch',
      'Funding / Stage',
      'Company Status',
      'Website',
      'Source',
    ];
    const sampleRows = SAMPLE_COMPANIES.map((c) => [
      c.company,
      c.founders,
      c.emailId,
      c.sector,
      c.subSector,
      c.founded,
      c.ycBatch,
      c.fundingStage,
      c.companyStatus,
      c.website,
      c.source,
    ]);
    const csvContent = Papa.unparse({
      fields: headers,
      data: sampleRows,
    });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'careerpulse_companies_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="border border-slate-200 bg-white rounded-lg overflow-hidden">
      {/* Campaign Configuration Bar: Gmail Account Input & Optional Target Title/Role Input */}
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-3.5 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="gmail-account-input"
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 mb-1"
          >
            <Mail className="h-3.5 w-3.5 text-blue-600" />
            <span>Your Gmail Account (For Staging Drafts)</span>
          </label>
          <input
            id="gmail-account-input"
            type="email"
            value={targetGmailAccount}
            onChange={(e) => onUpdateTargetGmailAccount(e.target.value)}
            placeholder="Enter your Gmail address (e.g. yourname@gmail.com)"
            className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Used as your sign-in account hint when staging drafts in Gmail (not repeated inside the email body).
          </p>
        </div>

        <div>
          <label
            htmlFor="target-role-input"
            className="flex items-center justify-between text-xs font-semibold text-slate-800 mb-1"
          >
            <span className="inline-flex items-center gap-1.5">
              <Briefcase className="h-3.5 w-3.5 text-blue-600" />
              <span>Target Title / Role Filter (Optional)</span>
            </span>
            <span className="text-[11px] font-normal text-slate-500">
              Leave blank to match any open role
            </span>
          </label>
          <div className="flex items-center gap-2">
            <input
              id="target-role-input"
              type="text"
              value={targetRoleTitle}
              onChange={(e) => onUpdateTargetRoleTitle(e.target.value)}
              placeholder="e.g. Internship, Software Engineer Intern, Full-Stack Engineer, AI Engineer..."
              className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
            />
            {targetRoleTitle && (
              <button
                type="button"
                onClick={() => onUpdateTargetRoleTitle('')}
                className="px-2.5 py-1.5 text-xs text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                Clear
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            Example: Enter <strong>Internship</strong> to search each company&apos;s website specifically for internship openings matching your resume.
          </p>
        </div>

        {/* Minimal Project Description Checkbox */}
        <div className="md:col-span-2 pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="minimal-project-desc-checkbox"
            className="inline-flex items-center gap-2 text-xs text-slate-800 cursor-pointer select-none"
          >
            <input
              id="minimal-project-desc-checkbox"
              type="checkbox"
              checked={minimalProjectDescription}
              onChange={(e) =>
                onUpdateMinimalProjectDescription(e.target.checked)
              }
              className="h-3.5 w-3.5 rounded-xs border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span className="font-medium">
              Keep project descriptions minimal in email body
            </span>
            <span className="text-slate-500">
              (short, high-level summary without heavy technical details — full details stay in your attached resume)
            </span>
          </label>
        </div>
      </div>

      {/* Segmented Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-slate-50/70 px-5 py-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md">
          <button
            type="button"
            onClick={() => setActiveInputTab('spreadsheet')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
              activeInputTab === 'spreadsheet'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-blue-600" />
            <span>1. Company Spreadsheet Input ({companies.length} loaded)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveInputTab('resume')}
            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
              activeInputTab === 'resume'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="h-3.5 w-3.5 text-blue-600" />
            <span>
              2. Candidate Resume &amp; Attachment ({resume.fileName || resume.candidateName})
            </span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span>Spreadsheet Schema:</span>
          <span className="font-mono text-[11px] text-slate-700">
            Company · Founders · Email ID · Sector · Sub-sector · Founded · YC Batch · Funding / Stage · Company Status · Website · Source
          </span>
        </div>
      </div>

      {/* Tab 1: Spreadsheet Input */}
      {activeInputTab === 'spreadsheet' && (
        <div className="p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setSheetMode('upload')}
                className={`px-3 py-1.5 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                  sheetMode === 'upload'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Upload CSV / Excel (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => setSheetMode('gsheet')}
                className={`px-3 py-1.5 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                  sheetMode === 'gsheet'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Import from Google Sheets
              </button>
              <button
                type="button"
                onClick={() => setSheetMode('manual')}
                className={`px-3 py-1.5 text-xs font-medium rounded-xs transition-colors whitespace-nowrap shrink-0 ${
                  sheetMode === 'manual'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Add Single Company Row
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadTemplateCsv}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                Download 11-Column CSV Template
              </button>
              <button
                type="button"
                onClick={() => onUpdateCompanies(SAMPLE_COMPANIES)}
                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
              >
                Reset to Sample YC Sheet
              </button>
            </div>
          </div>

          {sheetMode === 'upload' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
              <label className="lg:col-span-2 flex flex-col items-center justify-center border border-dashed border-slate-300 bg-slate-50/50 hover:bg-slate-50 p-6 rounded-md cursor-pointer transition-colors">
                <Upload className="h-6 w-6 text-blue-600 mb-2" />
                <span className="text-sm font-medium text-slate-900">
                  Drop your company spreadsheet here, or click to browse
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  Supports .CSV, .TSV, and Excel .XLSX files with the 11 standard columns
                </span>
                <input
                  type="file"
                  accept=".csv,.tsv,.xlsx,.xls"
                  onChange={handleSpreadsheetFileUpload}
                  className="hidden"
                />
              </label>

              <div className="border border-slate-200 bg-slate-50/60 p-4 rounded-md flex flex-col justify-between text-xs text-slate-600">
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    Supported Spreadsheet Columns
                  </div>
                  <p className="text-slate-500 leading-relaxed">
                    Columns are automatically matched by name: Company, Founders, Email ID, Sector, Sub-sector, Founded, YC Batch, Funding / Stage, Company Status, Website, and Source.
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/80 flex items-center justify-between text-slate-700">
                  <span>Active Dataset:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {companies.length} companies
                  </span>
                </div>
              </div>
            </div>
          )}

          {sheetMode === 'gsheet' && (
            <div className="border border-slate-200 bg-slate-50/60 p-4 rounded-md space-y-4">
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Link2 className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={sheetUrlInput}
                    onChange={(e) => setSheetUrlInput(e.target.value)}
                    placeholder="Paste Google Sheets URL or Spreadsheet ID (e.g. https://docs.google.com/spreadsheets/d/...)"
                    className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleInspectGoogleSheet}
                  disabled={isLoadingSheet || !sheetUrlInput.trim()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isLoadingSheet ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isGoogleAuthenticated
                      ? 'Fetch Google Sheet'
                      : 'Sign in & Fetch Google Sheet'}
                  </span>
                </button>
              </div>

              {availableSheetTabs.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200 text-xs">
                  <span className="font-medium text-slate-700">
                    Spreadsheet: {sheetDocTitle}
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className="text-slate-500">Select Sheet Tab:</span>
                  <div className="flex items-center gap-1.5">
                    {availableSheetTabs.map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => handleSelectSheetTab(tab)}
                        className={`px-2.5 py-1 text-xs rounded-xs border transition-colors whitespace-nowrap shrink-0 ${
                          selectedSheetTab === tab
                            ? 'bg-blue-600 text-white border-blue-600 font-medium'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {sheetMode === 'manual' && (
            <form
              onSubmit={handleAddManualCompany}
              className="border border-slate-200 bg-slate-50/60 p-4 rounded-md space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Company Name *"
                  value={manualCompany.company}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, company: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Founders (e.g. Jane Doe)"
                  value={manualCompany.founders}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, founders: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="email"
                  placeholder="Email ID (e.g. founders@company.com)"
                  value={manualCompany.emailId}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, emailId: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Website (e.g. https://company.com)"
                  value={manualCompany.website}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, website: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Sector (e.g. Developer Tools)"
                  value={manualCompany.sector}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, sector: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Sub-sector (e.g. AI Infrastructure)"
                  value={manualCompany.subSector}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, subSector: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Founded Year (e.g. 2024)"
                  value={manualCompany.founded}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, founded: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="YC Batch (e.g. W24)"
                  value={manualCompany.ycBatch}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, ycBatch: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Funding / Stage (e.g. Seed)"
                  value={manualCompany.fundingStage}
                  onChange={(e) =>
                    setManualCompany({
                      ...manualCompany,
                      fundingStage: e.target.value,
                    })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Company Status (e.g. Active)"
                  value={manualCompany.companyStatus}
                  onChange={(e) =>
                    setManualCompany({
                      ...manualCompany,
                      companyStatus: e.target.value,
                    })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Source (e.g. YC Directory)"
                  value={manualCompany.source}
                  onChange={(e) =>
                    setManualCompany({ ...manualCompany, source: e.target.value })
                  }
                  className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Company to Table</span>
                </button>
              </div>
            </form>
          )}

          {sheetError && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-3.5 py-2.5 rounded-md">
              {sheetError}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Candidate Resume Input & Original File Attachment */}
      {activeInputTab === 'resume' && (
        <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left column: Upload or paste resume */}
          <div className="lg:col-span-7 space-y-3 flex flex-col justify-between">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Candidate Resume &amp; Original Attachment
                </h3>
                <p className="text-xs text-slate-500">
                  Upload your original PDF/DOCX/TXT resume. CareerPulse preserves the exact original file to attach automatically to every Gmail draft and extracts your skills for job matching.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 cursor-pointer transition-colors whitespace-nowrap shrink-0">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload Original Resume (PDF / DOCX / TXT)</span>
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,.txt,.md,image/*"
                    onChange={handleResumeFileUpload}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    clearOriginalResumeBinary();
                    setRawResumeText(DEFAULT_SAMPLE_RESUME.fullExtractedText);
                    onUpdateResume({
                      ...DEFAULT_SAMPLE_RESUME,
                      originalFileBase64: utf8ToBase64(
                        DEFAULT_SAMPLE_RESUME.fullExtractedText
                      ),
                      originalFileMimeType: 'text/plain',
                      originalFileSizeBytes:
                        DEFAULT_SAMPLE_RESUME.fullExtractedText.length,
                    });
                  }}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  Load Default Profile
                </button>
              </div>
            </div>

            <textarea
              rows={8}
              value={rawResumeText}
              onChange={(e) => setRawResumeText(e.target.value)}
              placeholder="Paste your full resume text, technical stack, projects, and accomplishments here..."
              className="w-full p-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 focus:bg-white leading-relaxed"
            />

            <div className="flex items-center justify-between gap-4">
              {resumeError ? (
                <span className="text-xs text-red-600">{resumeError}</span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                  <Paperclip className="h-3.5 w-3.5 text-blue-600" />
                  <span>
                    Attached to Gmail Drafts:{' '}
                    <strong className="font-mono text-slate-900">
                      {resume.fileName || 'Candidate_Resume.txt'}
                    </strong>
                  </span>
                </span>
              )}

              <button
                type="button"
                onClick={handleAnalyzeRawResumeText}
                disabled={isParsingResume || !rawResumeText.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {isParsingResume ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {isParsingResume
                    ? 'Extracting Resume Profile...'
                    : 'Update & Parse Resume'}
                </span>
              </button>
            </div>
          </div>

          {/* Right column: Extracted Structured Resume Card */}
          <div className="lg:col-span-5 border border-slate-200 bg-slate-50/70 p-4 rounded-md flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    {resume.candidateName || 'Candidate'}
                  </div>
                  <div className="text-xs text-slate-600">{resume.headline}</div>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <Check className="h-3.5 w-3.5" />
                  <span>Original Resume Attached</span>
                </span>
              </div>

              <div className="border border-blue-200 bg-blue-50/60 px-3 py-2 rounded-md flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Paperclip className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                  <span className="font-mono font-medium text-slate-900 truncate">
                    {resume.fileName || 'Candidate_Resume.txt'}
                  </span>
                  {resume.originalFileSizeBytes ? (
                    <span className="text-[11px] text-slate-500 font-mono shrink-0">
                      ({formatFileSize(resume.originalFileSizeBytes)})
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11px] text-blue-700">
                    {resume.fileName?.toLowerCase().endsWith('.pdf') &&
                    isValidPdfBase64(resume.originalFileBase64)
                      ? 'Original PDF · Links preserved'
                      : resume.originalFileBase64
                      ? 'Original binary ready'
                      : 'Auto-attached'}
                  </span>
                  {resume.originalFileBase64 && (
                    <button
                      type="button"
                      onClick={handleVerifyDownloadResume}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-xs hover:bg-slate-100"
                      title="Download the exact attached file to verify PDF links"
                    >
                      <Download className="h-3 w-3" />
                      <span>Verify</span>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500 mb-1">
                  Experience Summary
                </div>
                <p className="text-xs text-slate-700 leading-relaxed">
                  {resume.experienceSummary}
                </p>
              </div>

              <div>
                <div className="text-xs font-medium text-slate-500 mb-1">
                  Extracted Domain &amp; Technical Skills
                </div>
                <p className="text-xs text-slate-800 font-medium leading-relaxed">
                  {(resume.skills || []).join(' · ')}
                </p>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="resume-phone-input"
                  className="text-slate-600 font-medium whitespace-nowrap"
                >
                  Sign-Off Phone Number:
                </label>
                <input
                  id="resume-phone-input"
                  type="tel"
                  value={
                    resume.phone ??
                    extractPhoneFromText(resume.fullExtractedText)
                  }
                  onChange={(e) =>
                    onUpdateResume({
                      ...resume,
                      phone: e.target.value,
                    })
                  }
                  placeholder="+1 (555) 123-4567"
                  className="w-44 px-2.5 py-1 text-xs font-mono bg-white border border-slate-300 rounded-xs focus:outline-none focus:border-blue-600 text-slate-900"
                />
              </div>
              <div className="flex items-center justify-between text-slate-500">
                <span>Draft Account Target:</span>
                <span className="font-mono text-slate-800">
                  {targetGmailAccount || 'Not set (enter above)'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
