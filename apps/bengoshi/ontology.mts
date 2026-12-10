import { defineAction, defineLink, defineObject } from '@osdk/maker';

export const RID = 'ri.ontology.yataverse.ontology.bengoshi';
const text = { type: 'string' } as const;
const texts = { type: 'string', array: true } as const;
const integer = { type: 'integer' } as const;
const time = { type: 'timestamp' } as const;

const guide = defineObject({
  apiName: 'PublicDirectoryGuide', displayName: 'Public Directory Guide',
  pluralDisplayName: 'Public Directory Guides', primaryKeyPropertyApiName: 'id', titlePropertyApiName: 'titleJa',
  properties: { id: text, directoryId: text, url: text, titleJa: text, titleEn: text, summaryJa: text,
    summaryEn: text, usageStepsJa: texts, usageStepsEn: texts },
});

const lawyer = defineObject({
  apiName: 'LawyerProfile', displayName: 'Lawyer Profile', pluralDisplayName: 'Lawyer Profiles',
  primaryKeyPropertyApiName: 'registrationNumber', titlePropertyApiName: 'name',
  properties: {
    name: text, kana: text, registrationNumber: text, barAssociation: text, qualificationStatus: text,
    verifiedAt: time, officeName: text, officeAddress: text, regionCode: text, publicWebsite: text,
    publicEmail: text, publicPhone: text, practiceAreas: texts, languages: texts, intakeStatus: text,
  },
});

const attestation = defineObject({
  apiName: 'CredentialAttestation', displayName: 'Credential Attestation',
  pluralDisplayName: 'Credential Attestations', primaryKeyPropertyApiName: 'id', titlePropertyApiName: 'status',
  properties: { id: text, registrationNumber: text, status: text, verifiedAt: time, expiresAt: time, source: text },
});

const complianceExport = defineObject({
  apiName: 'AdRuleComplianceExport', displayName: 'Ad Rule Compliance Export',
  pluralDisplayName: 'Ad Rule Compliance Exports', primaryKeyPropertyApiName: 'id', titlePropertyApiName: 'id',
  properties: { id: text, registrationNumber: text, exportedAt: time, retainUntil: time, feeJpy: integer,
    listingHistoryJson: text, zeroFeeTerms: text },
});

const importedMemo = defineObject({
  apiName: 'SoudanImportPackage', displayName: 'Soudan Import Package',
  pluralDisplayName: 'Soudan Import Packages', primaryKeyPropertyApiName: 'id', titlePropertyApiName: 'id',
  properties: { id: text, sessionId: text, schema: text, importedAt: time },
});

const audit = defineObject({
  apiName: 'AuditRecord', displayName: 'Audit Record', pluralDisplayName: 'Audit Records',
  primaryKeyPropertyApiName: 'id', titlePropertyApiName: 'operation',
  properties: { id: text, sessionId: text, actorKind: text, operation: text, outcome: text,
    recordedAt: time, hash: text, previousHash: text },
});

function link(apiName: string, one: ReturnType<typeof defineObject>, many: ReturnType<typeof defineObject>,
  forward: string, reverse: string, foreignKey: string) {
  defineLink({ apiName, one: { object: one, metadata: { apiName: forward } },
    toMany: { object: many, metadata: { apiName: reverse } }, manyForeignKeyProperty: foreignKey });
}

link('lawyer-attestations', lawyer, attestation, 'attestations', 'lawyer', 'registrationNumber');
link('lawyer-compliance-exports', lawyer, complianceExport, 'complianceExports', 'lawyer', 'registrationNumber');
link('guide-links', guide, guide, 'links', 'directory', 'directoryId');
link('session-audits', importedMemo, audit, 'audits', 'session', 'sessionId');

// The production definition fixes the closed O10 gates in the compiled IR.
// User-presence, O4 and legal checks additionally apply at the host dispatch boundary.
type Action = Parameters<typeof defineAction>[0];
const parameter = (id: string, type: 'string' | 'boolean') => ({ id, displayName: id, type,
  validation: { required: true, allowedValues: { type: type === 'string' ? 'text' : 'boolean' } as const } });
const allowed = { type: 'true', true: {} } as const;
const closed = { type: 'not', not: { condition: allowed } } as const;

function action(apiName: string, displayName: string, parameters: NonNullable<Action['parameters']>,
  condition: typeof allowed | typeof closed) {
  defineAction({ apiName, displayName, parameters, status: 'active',
    entities: { affectedObjectTypes: [audit.apiName], affectedInterfaceTypes: [], affectedLinkTypes: [], typeGroups: [] },
    rules: [{ type: 'addObjectRule', addObjectRule: { objectTypeId: audit.apiName, propertyValues: {
      operation: { type: 'staticValue', staticValue: { type: 'string', string: apiName } },
    }, structFieldValues: {} } }],
    validation: [{ condition, displayMetadata: { failureMessage: 'External review required', typeClasses: [] } }] });
}

action('open-direct-contact', 'Open Direct Contact',
  [parameter('registrationNumber', 'string'), parameter('consentReceipt', 'string')], closed);
action('export-ad-compliance-record', 'Export Ad Compliance Record', [parameter('registrationNumber', 'string')], allowed);
action('import-soudan-memo-manual', 'Import Soudan Memo Manually', [parameter('packageJson', 'string')], allowed);
action('record-conflict-check', 'Record Conflict Check',
  [parameter('inquiryId', 'string'), parameter('confirmClear', 'boolean')], closed);
