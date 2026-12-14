import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  formatEmailBody,
  formatEmailBodyToHtml,
  sanitizeEmailSubject,
  parseFormattedEmailBlocks,
  extractPhoneFromText,
  EmailFormatContext,
} from '../utils/emailFormatter';

export { sanitizeEmailSubject, parseFormattedEmailBlocks, extractPhoneFromText };
export type { EmailFormatContext };

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
];

function createGoogleProvider(loginHintEmail?: string) {
  const provider = new GoogleAuthProvider();
  SCOPES.forEach((scope) => provider.addScope(scope));
  if (loginHintEmail && loginHintEmail.trim()) {
    provider.setCustomParameters({
      login_hint: loginHintEmail.trim(),
    });
  }
  return provider;
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (
  loginHintEmail?: string
): Promise<{
  user: User;
  accessToken: string;
} | null> => {
  try {
    isSigningIn = true;
    const provider = createGoogleProvider(loginHintEmail);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token: string | null =
      credential?.accessToken ||
      (result as any)?._tokenResponse?.oauthAccessToken ||
      null;

    if (!token) {
      throw new Error('Failed to obtain Google Workspace access token.');
    }

    cachedAccessToken = token;
    return { user: result.user, accessToken: token };
  } catch (error) {
    console.error('Google Sign-In error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logout = async () => {
  await auth.signOut();
  cachedAccessToken = null;
};

// Encode UTF-8 string to standard base64
export function utf8ToBase64(str: string): string {
  const utf8Bytes = new TextEncoder().encode(str);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < utf8Bytes.length; i += chunkSize) {
    const slice = utf8Bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

// Encode RFC 2822 email message into base64url required by Gmail API
function toBase64Url(str: string): string {
  return utf8ToBase64(str)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// Wrap base64 string at 76 characters per line per RFC 2045
function foldBase64(base64Str: string): string {
  // Strip any data URL prefix if accidentally passed
  const stripped = base64Str.includes(',')
    ? base64Str.split(',')[1]
    : base64Str;
  const clean = stripped.replace(/[^A-Za-z0-9+/=]/g, '');
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += 76) {
    chunks.push(clean.slice(i, i + 76));
  }
  return chunks.join('\r\n');
}

// Encode UTF-8 subject header per RFC 2047 if non-ASCII characters exist
function encodeMimeSubject(subject: string): string {
  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(cleanSubject)) {
    return cleanSubject;
  }
  return `=?UTF-8?B?${utf8ToBase64(cleanSubject)}?=`;
}

// Sanitize recipient email for RFC 2822 To header
export function sanitizeRecipientEmail(
  rawEmail: string,
  fallbackDomainOrCompany: string
): string {
  const cleaned = (rawEmail || '').trim();
  // Extract first valid email if multiple or formatted
  const emailMatch = cleaned.match(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
  );
  if (emailMatch) {
    return emailMatch[0];
  }
  // Fallback domain
  let domain = (fallbackDomainOrCompany || 'company.com')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .replace(/[^a-zA-Z0-9.-]/g, '')
    .toLowerCase();
  if (!domain.includes('.')) {
    domain = `${domain || 'company'}.com`;
  }
  return `founders@${domain}`;
}

export interface EmailAttachment {
  filename: string;
  mimeType: string;
  base64Data: string;
}

export interface CreateGmailDraftParams {
  to: string;
  subject: string;
  body: string;
  fromEmail?: string;
  attachment?: EmailAttachment;
  accessTokenOverride?: string;
}

export interface GmailDraftResponse {
  id: string;
  message: {
    id: string;
    threadId: string;
  };
}

// Normalize and format plain text email body using shared markdown-free formatter
export function formatEmailBodyPlainText(
  rawBody: string,
  context?: EmailFormatContext
): string {
  return formatEmailBody(rawBody, context);
}

// Convert formatted plain-text email into clean, native-looking Gmail HTML
export function formatEmailBodyHtml(
  rawBody: string,
  context?: EmailFormatContext
): string {
  return formatEmailBodyToHtml(rawBody, context);
}

export async function createGmailDraft(
  params: CreateGmailDraftParams
): Promise<GmailDraftResponse> {
  const token = params.accessTokenOverride || (await getAccessToken());
  if (!token) {
    throw new Error('AUTH_REQUIRED');
  }

  const cleanSubject = sanitizeEmailSubject(params.subject || 'Introduction');
  const formattedPlain = formatEmailBodyPlainText(params.body || '').replace(
    /\r?\n/g,
    '\r\n'
  );
  const formattedHtml = formatEmailBodyHtml(params.body || '');

  const altBoundary = `careerpulse_alt_${Date.now().toString(36)}`;
  let mimeString = '';

  if (params.attachment && params.attachment.base64Data) {
    const mixedBoundary = `careerpulse_mixed_${Date.now().toString(36)}`;
    const safeFilename = (params.attachment.filename || 'Resume.pdf').replace(
      /["\r\n<>\\/:|?*]/g,
      '_'
    );
    const mimeType = params.attachment.mimeType || 'application/octet-stream';

    const lines = [
      `To: ${params.to}`,
      `Subject: ${encodeMimeSubject(cleanSubject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
      '',
      `--${mixedBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      foldBase64(utf8ToBase64(formattedPlain)),
      '',
      `--${altBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      foldBase64(utf8ToBase64(formattedHtml)),
      '',
      `--${altBoundary}--`,
      '',
      `--${mixedBoundary}`,
      `Content-Type: ${mimeType}; name="${safeFilename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFilename}"`,
      '',
      foldBase64(params.attachment.base64Data),
      '',
      `--${mixedBoundary}--`,
      '',
    ];
    mimeString = lines.join('\r\n');
  } else {
    const lines = [
      `To: ${params.to}`,
      `Subject: ${encodeMimeSubject(cleanSubject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      foldBase64(utf8ToBase64(formattedPlain)),
      '',
      `--${altBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      foldBase64(utf8ToBase64(formattedHtml)),
      '',
      `--${altBoundary}--`,
      '',
    ];
    mimeString = lines.join('\r\n');
  }

  let res: Response;

  // Use Gmail API multipart media upload endpoint for larger payloads (> 2 MB)
  // to avoid double-base64 overhead and preserve multi-MB PDFs (with all embedded links) losslessly.
  if (mimeString.length > 2 * 1024 * 1024) {
    const uploadBoundary = `careerpulse_upload_${Date.now().toString(36)}`;
    const multipartBody = [
      `--${uploadBoundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      '{}',
      `--${uploadBoundary}`,
      'Content-Type: message/rfc822',
      '',
      mimeString,
      `--${uploadBoundary}--`,
      '',
    ].join('\r\n');

    res = await fetch(
      'https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary="${uploadBoundary}"`,
        },
        body: multipartBody,
      }
    );
  } else {
    const rawMessage = toBase64Url(mimeString);
    res = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            raw: rawMessage,
          },
        }),
      }
    );
  }

  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('AUTH_REQUIRED');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const apiMessage =
      errData?.error?.message || `Gmail API error (HTTP ${res.status})`;
    if (
      res.status === 403 &&
      (apiMessage.toLowerCase().includes('insufficient') ||
        apiMessage.toLowerCase().includes('scope') ||
        apiMessage.toLowerCase().includes('permission'))
    ) {
      cachedAccessToken = null;
      throw new Error('INSUFFICIENT_PERMISSION');
    }
    throw new Error(apiMessage);
  }

  return res.json();
}

// Extract Spreadsheet ID from a Google Sheets URL or raw ID
export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

export interface SheetMetadata {
  title: string;
  sheetNames: string[];
}

export async function fetchSpreadsheetMetadata(
  spreadsheetInput: string
): Promise<SheetMetadata> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('AUTH_REQUIRED');
  }

  const spreadsheetId = extractSpreadsheetId(spreadsheetInput);
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=properties.title,sheets.properties.title`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (res.status === 401 || res.status === 403) {
    throw new Error('AUTH_REQUIRED');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(
      errData?.error?.message ||
        `Unable to read Google Sheet (${res.status}). Check the link or permissions.`
    );
  }

  const data = await res.json();
  const sheetNames =
    data.sheets?.map((s: any) => s.properties?.title).filter(Boolean) || [];

  return {
    title: data.properties?.title || 'Untitled Spreadsheet',
    sheetNames,
  };
}

export async function fetchSpreadsheetRows(
  spreadsheetInput: string,
  sheetName: string
): Promise<string[][]> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('AUTH_REQUIRED');
  }

  const spreadsheetId = extractSpreadsheetId(spreadsheetInput);
  const range = `${sheetName}!A1:Z500`;
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(range)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (res.status === 401 || res.status === 403) {
    throw new Error('AUTH_REQUIRED');
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(
      errData?.error?.message || `Failed to fetch rows from ${sheetName}.`
    );
  }

  const data = await res.json();
  return data.values || [];
}
