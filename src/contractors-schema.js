// Contractor tables. Created the first time the owner publishes the agreement.
// New tables only; nothing existing is changed.
export const CONTRACTOR_TABLES = [
  `CREATE TABLE IF NOT EXISTS "ContractorApplication" (
  "id" TEXT NOT NULL PRIMARY KEY, "kind" TEXT NOT NULL, "name" TEXT NOT NULL, "business" TEXT, "phone" TEXT NOT NULL,
  "email" TEXT NOT NULL, "details" TEXT NOT NULL, "quizScore" INTEGER NOT NULL, "quizPassed" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "tokenHash" TEXT, "tokenExpires" TEXT, "stripeSessionId" TEXT,
  "idStatus" TEXT NOT NULL DEFAULT 'none', "idName" TEXT, "idConsentAt" TEXT, "viewedAt" TEXT, "approvedAt" TEXT, "party" TEXT,
  "createdAt" TEXT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ContractorApplication_email_key" ON "ContractorApplication"("email")`,
  `CREATE INDEX IF NOT EXISTS "ContractorApplication_token_idx" ON "ContractorApplication"("tokenHash")`,
  `CREATE TABLE IF NOT EXISTS "ContractorAgreement" (
  "version" INTEGER PRIMARY KEY AUTOINCREMENT, "body" TEXT NOT NULL, "createdAt" TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "ContractorSignature" (
  "id" TEXT NOT NULL PRIMARY KEY, "applicationId" TEXT NOT NULL UNIQUE REFERENCES "ContractorApplication"("id"),
  "version" INTEGER NOT NULL, "docText" TEXT NOT NULL, "docHash" TEXT NOT NULL, "signerName" TEXT NOT NULL,
  "signerTitle" TEXT, "business" TEXT NOT NULL, "initials" TEXT NOT NULL, "ip" TEXT, "userAgent" TEXT, "signedAt" TEXT NOT NULL,
  "coName" TEXT, "coTitle" TEXT, "coSignedAt" TEXT, "partyType" TEXT
)`,
];
