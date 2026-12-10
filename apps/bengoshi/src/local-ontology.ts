import { createClient } from '@osdk/client';
import { LawyerProfile, PublicDirectoryGuide, exportAdComplianceRecord, importSoudanMemoManual } from '../sdk/index.js';
import { APP_SCOPE, DEFINITION_DIGEST, ORIGIN, RID, createInProcessFetch, type ReadRows, type Row } from './in-process-fetch.ts';
import { filterAndSortLawyers, evaluateVerificationStatus, validateSortMode } from './model.js';
import { PUBLIC_SEARCH_GUIDE_LINKS } from './legal-notices.js';

const binding = { appScope: APP_SCOPE, rid: RID, digest: DEFINITION_DIGEST };
const index = 'official-directory';
const guideRows = [
  { id: index, titleJa: '公的な弁護士検索案内', titleEn: 'Official lawyer search guide' },
  ...PUBLIC_SEARCH_GUIDE_LINKS.map(item => ({ id: item.id, directoryId: index, url: item.url,
    titleJa: item.title.ja, titleEn: item.title.en, summaryJa: item.summary.ja, summaryEn: item.summary.en,
    usageStepsJa: item.usageSteps.ja, usageStepsEn: item.usageSteps.en })),
];
const order = { kana_asc: 'kana', reg_no_asc: 'registrationNumber', prefecture_asc: 'regionCode' } as const;

type Lawyer = {
  id: string; synthetic: boolean; name: string; name_kana: string; registration_number: string;
  bar_association: string; office_name: string; address: string; prefecture_code: string;
  website_url?: string; email?: string; phone?: string; practice_areas: string[]; languages: string[];
  intake_status?: string; verification: Parameters<typeof evaluateVerificationStatus>[0];
};

function projected(lawyer: Lawyer, now: string): Row {
  const verification = evaluateVerificationStatus(lawyer.verification, now);
  return { name: lawyer.name, kana: lawyer.name_kana, registrationNumber: lawyer.registration_number,
    barAssociation: lawyer.bar_association, qualificationStatus: verification.effectiveStatus,
    verifiedAt: lawyer.verification?.verified_at || undefined, officeName: lawyer.office_name, officeAddress: lawyer.address,
    regionCode: lawyer.prefecture_code, publicWebsite: lawyer.website_url, publicEmail: lawyer.email, publicPhone: lawyer.phone,
    practiceAreas: lawyer.practice_areas, languages: lawyer.languages, intakeStatus: lawyer.intake_status };
}

type ApplyAction = NonNullable<Parameters<typeof createInProcessFetch>[0]['apply']>;
function clientFor(rows: ReadRows, apply?: ApplyAction) {
  const token = crypto.randomUUID();
  return createClient(ORIGIN, RID, async () => token, undefined, createInProcessFetch({ binding, token, rows, apply }));
}

export async function readPublicGuide() {
  const client = clientFor(type => type === 'PublicDirectoryGuide' ? guideRows : []);
  const result = await client(PublicDirectoryGuide).where({ directoryId: index }).fetchPage({ $pageSize: 20 });
  return result.data.map(row => ({ id: row.id, url: row.url, title: { ja: row.titleJa, en: row.titleEn },
    summary: { ja: row.summaryJa, en: row.summaryEn }, usageSteps: { ja: row.usageStepsJa, en: row.usageStepsEn } }));
}

function lawyerRows(lawyers: readonly Lawyer[], now: string): ReadRows {
  const synthetic = lawyers.filter(lawyer => lawyer.synthetic === true && /^990\d{3}$/.test(lawyer.registration_number));
  return type => {
    if (type === 'LawyerProfile') return synthetic.map(lawyer => projected(lawyer, now));
    if (type === 'CredentialAttestation') return synthetic.map(lawyer => ({ id: `attestation-${lawyer.registration_number}`,
      registrationNumber: lawyer.registration_number, status: evaluateVerificationStatus(lawyer.verification, now).effectiveStatus,
      verifiedAt: lawyer.verification?.verified_at || undefined, expiresAt: lawyer.verification?.expires_at || undefined,
      source: lawyer.verification?.method || undefined }));
    return [];
  };
}

export async function searchLawyers(lawyers: readonly Lawyer[], options: NonNullable<Parameters<typeof filterAndSortLawyers>[1]>) {
  const sort = options.sort ?? 'kana_asc';
  const checked = validateSortMode(sort);
  if (!checked.ok || !Object.hasOwn(order, sort)) throw Object.assign(new Error(checked.error), { code: checked.error });
  // Scope and legacy search normalization stay in the existing domain policy.
  const candidates = filterAndSortLawyers(lawyers, { ...options, sort });
  const now = options.nowIso ?? new Date().toISOString();
  const client = clientFor(lawyerRows(candidates, now));
  const directory = client(LawyerProfile);
  const objects = options.prefectureCode ? directory.where({ regionCode: options.prefectureCode }) : directory;
  const results = await objects.fetchPage({ $pageSize: 100, $orderBy: { [order[sort as keyof typeof order]]: 'asc' } });
  const withLegacyFacts = new Map(candidates.map(lawyer => [lawyer.registration_number, lawyer]));
  return results.data.map(row => withLegacyFacts.get(row.registrationNumber)!);
}

export async function findLawyer(lawyers: readonly Lawyer[], id: string, now: string) {
  const input = lawyers.find(item => item.id === id && item.synthetic === true);
  if (!input) return undefined;
  const client = clientFor(lawyerRows(lawyers, now));
  const row = await client(LawyerProfile).fetchOne(input.registration_number);
  return row ? { ...input, evaluatedVerification: evaluateVerificationStatus(input.verification, now) } : undefined;
}

// The host supplies the audited implementation and its trusted user-gesture
// context. The published guide and agent reader never receive this capability.
export function createManualActions(apply: ApplyAction) {
  const client = clientFor(() => [], apply);
  return Object.freeze({
    exportCompliance: (registrationNumber: string) => client(exportAdComplianceRecord).applyAction({ registrationNumber }),
    importMemo: (packageJson: string) => client(importSoudanMemoManual).applyAction({ packageJson }),
  });
}
