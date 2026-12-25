# ISMS Builder – Data Model

All data is stored as JSON files in `data/`. The SQLite backend mirrors the same schema.
Soft-delete: records are never physically removed — `deletedAt` marks them as deleted.

---

## Common Fields (all modules)

| Field | Type | Description |
|---|---|---|
| `id` | string | `Date.now().toString(36) + random` — URL-safe, sortable |
| `createdAt` | ISO 8601 | Creation timestamp |
| `updatedAt` | ISO 8601 | Last modification timestamp |
| `deletedAt` | ISO 8601 \| null | Soft-delete marker; null = active |
| `deletedBy` | string \| null | Username who deleted the record |
| `linkedControls` | string[] | SoA Control IDs (e.g. `["ISO-5.9", "BSI-ORP.3"]`) |
| `linkedPolicies` | string[] | Template IDs of linked policy documents |

---

## Sessions (`data/sessions.json`)

```json
{ "<jti>": { "u": "admin", "exp": 1792000000 } }
```

Server-side session list: a login token (JWT cookie `sm_session`) is valid only while its `jti` is listed here. One concurrent
session per account (a new sign-in ends the previous one); logout, password change, role/domain/function change, admin reset and
account deletion remove sessions. File mode 0600; expired entries are pruned. Marker file `data/.production`: the instance is in
production use (set by the demo reset); demo passwords are rejected from then on.

The local JWT carries the authorization snapshot plus `authSource` (`local`, `oidc` or `dev`) and the session-specific `mfaVerified` flag.
For OIDC, `mfaVerified` is true only when the configured provider MFA checks passed. Provider ID and access tokens are not persisted and
never become `sm_session`; only the local JWT and its server-side `jti` session are used.

## Users (`data/rbac_users.json`)

```json
{
  "admin": {
    "username": "admin",
    "email": "admin@example.com",
    "role": "admin",
    "domain": "Global",
    "passwordHash": "$2a$10$...",
    "totpSecret": "",
    "totpVerified": false,
    "sections": [],
    "oidcIdentities": [
      { "issuer": "https://id.example.com", "sub": "stable-subject", "linkedAt": "2026-12-25T12:00:00Z" }
    ]
  }
}
```

**OIDC identities:** `oidcIdentities` is optional and links a local user to stable provider identities by `(issuer, sub)`.
Initial linking requires a unique local email with `email_verified=true`; email is not the permanent identity key. On every OIDC
sign-in, the first matching mapping rule completely replaces role, domain and functions; partial rules and privilege inheritance
are not allowed. The local `sections` field is not mapped and remains unchanged; it is currently profile/administration metadata,
not a server-side enforced access restriction. Identity links are removed from data exports. Linking, unlinking, authorization
changes, mapping removal, admin reset and demo password maintenance revoke affected existing sessions.

**Roles & Ranks:**

| Role | Rank | Capabilities |
|---|---|---|
| `reader` / `revision` | 1 | Read all modules |
| `editor` / `dept_head` / `qmb` | 2 | + Create/edit content |
| `contentowner` / `auditor` | 3 | + Approve, CISO/DSB settings |
| `admin` | 4 | + User management, delete, system config |

---

## Templates (`data/templates.json`)

```json
{
  "id": "abc123",
  "type": "Richtlinie",
  "language": "de",
  "title": "Passwort-Richtlinie",
  "content": "## Inhalt …",
  "owner": "admin",
  "version": 3,
  "status": "approved",
  "statusHistory": [
    { "status": "draft", "changedBy": "admin", "changedAt": "2026-01-01T10:00:00Z" }
  ],
  "versionHistory": [
    { "version": 3, "approvedBy": "admin", "approvedAt": "2026-03-01T12:00:00Z", "changes": "Abschnitt 4 ergänzt", "title": "Passwort-Richtlinie", "content": "## Inhalt …" }
  ],
  "parentId": null,
  "sortOrder": 0,
  "nextReviewDate": "2027-01-01",
  "applicableEntities": ["entity-1"],
  "linkedControls": ["ISO-5.1", "ISO-5.2"],
  "attachments": [
    { "id": "att1", "originalName": "policy.pdf", "storedName": "att1.pdf", "size": 102400 }
  ],
  "createdAt": "2026-01-01T09:00:00Z",
  "updatedAt": "2026-03-01T12:00:00Z",
  "deletedAt": null
}
```

**Lifecycle states:** `draft` → `review` → `approved` → `archived`

`version` steigt seit V 1.60 nur bei der Freigabe (`review` → `approved`), nicht beim Speichern; jede Freigabe schreibt einen Eintrag in `versionHistory` (mit Inhalts-Snapshot). Im Status `approved` sind `title` und `content` gesperrt. Die Spalte heißt `version_history` (JSON-Text).

---

## SoA Controls (`data/soa.json`)

```json
{
  "ISO-5.1": {
    "id": "ISO-5.1",
    "framework": "ISO27001",
    "theme": "Organisatorische Maßnahmen",
    "title": "Informationssicherheitsrichtlinien",
    "applicable": true,
    "status": "implemented",
    "owner": "admin",
    "justification": "Pflichtanforderung ISO 27001",
    "linkedTemplates": ["abc123"],
    "applicableEntities": []
  }
}
```

**Status values:** `not_started` | `in_progress` | `implemented` | `not_applicable`

---

## Risks (`data/risks.json`)

```json
{
  "id": "risk-1",
  "title": "Ransomware-Angriff",
  "category": "Cyberangriff",
  "description": "…",
  "probability": 3,
  "impact": 5,
  "score": 15,
  "inherentProbability": 5,
  "inherentImpact": 5,
  "targetProbability": 2,
  "targetImpact": 3,
  "treatment": "mitigate",
  "status": "open",
  "owner": "admin",
  "linkedControls": ["ISO-5.29"],
  "linkedTemplates": ["abc123"],
  "linkedAssets": ["asset-1"],
  "linkedAssetTypes": ["hardware_server"],
  "linkedSuppliers": ["supplier-1"],
  "treatments": [
    { "id": "t1", "description": "EDR einführen", "dueDate": "2026-06-01", "status": "in_progress" }
  ]
}
```

`score` und `riskLevel` (low/medium/high/critical) sind berechnet (Wahrscheinlichkeit × Auswirkung,
Schwellen ≤4 / ≤9 / ≤14 / darüber). Die vier Felder `inherent*` und `target*` sind optional (1–5 oder
`null`); `inherentScore`/`inherentLevel` und `targetScore`/`targetLevel` werden daraus berechnet und
nicht gespeichert (V 1.60). Bei SQLite/PostgreSQL liegen sie im JSON-Blob der Spalte `treatments`.
`linkedAssets`, `linkedAssetTypes` und `linkedSuppliers` sind ID-Listen (V 1.60); `GET /risks` filtert über
`?asset=`, `?assetType=` und `?supplier=`.

**Behandlungen (V 1.80):** Das Feld `treatments`/`treatmentPlans` wird nicht mehr im Risiko gespeichert. Es ist eine abgeleitete Sicht auf die
Maßnahmen im [Maßnahmenregister](#maßnahmenregister-datameasuresjson), deren `linkedRisks` die ID dieses Risikos enthält.

---

## Audits (`data/audits.json`, Tabelle `audits`)

```json
{
  "id": "aud_1760000000000_ab12",
  "ref": "AUD-2026-0001",
  "title": "Internes Audit Zugriffskontrolle",
  "type": "internal",
  "status": "in_progress",
  "standard": "ISO 27001:2022",
  "scope": "Annex A.5.15–5.18",
  "entityIds": ["entity-1"],
  "supplierId": null,
  "leadAuditor": "Alice",
  "team": ["Bob"],
  "plannedStart": "2026-11-02", "plannedEnd": "2026-11-06",
  "actualStart": "2026-11-02", "actualEnd": null,
  "followUpDate": "2027-02-01",
  "conclusion": "",
  "programId": "ap_1760000000000_cd34",
  "checklist": [
    { "id": "item_…", "controlId": "ISO-5.15", "question": "Ist die Zugriffssteuerung dokumentiert?",
      "result": "nonconform", "evidence": "", "notes": "Rollenkonzept fehlt", "findingId": "finding_…" }
  ],
  "createdBy": "alice", "createdAt": "…", "updatedAt": "…", "deletedAt": null
}
```
`result`: `open` | `conform` | `nonconform` | `not_applicable`. Findings verweisen mit `auditId` (und `sourceItemId` = Prüfpunkt) auf das Audit.

## Audit Programmes (`data/audit-programs.json`, Tabelle `audit_programs`)

```json
{ "id": "ap_…", "ref": "AP-2026-0001", "title": "Auditprogramm 2027", "year": 2027,
  "objectives": "…", "scope": "…", "status": "approved", "approvedBy": "carol", "approvedAt": "2026-12-01T…" }
```
Audits gehören über `programId` zu einem Programm; die Quartalsansicht ergibt sich aus `plannedStart`. Ein freigegebenes Programm ist gesperrt (`PUT` → 409).

---

## Assets (`data/assets.json`)

```json
{
  "id": "asset-1",
  "name": "SAP S/4HANA",
  "category": "software",
  "type": "ERP-System",
  "classification": "confidential",
  "criticality": "critical",
  "owner": "IT-Leitung",
  "location": "RZ Frankfurt",
  "status": "active",
  "endOfLifeDate": "2029-12-31",
  "entityId": "entity-1",
  "linkedControls": ["ISO-5.9", "ISO-5.10"],
  "linkedPolicies": ["abc123"]
}
```

**Categories:** `hardware` | `software` | `data` | `service` | `facility`
**Classification:** `public` | `internal` | `confidential` | `strictly_confidential`
**Criticality:** `low` | `medium` | `high` | `critical`

---

## BCM (`data/bcm.json`)

```json
{
  "bia": [{
    "id": "bia-1",
    "title": "ERP-System SAP",
    "processOwner": "IT-Leitung",
    "criticality": "critical",
    "rto": 4,
    "rpo": 1,
    "mtpd": 24,
    "dependencies": ["Netzwerk", "Strom"],
    "status": "approved",
    "linkedControls": ["ISO-5.29"],
    "linkedPolicies": []
  }],
  "plans": [{
    "id": "plan-1",
    "title": "IT-Wiederanlaufplan SAP",
    "type": "itp",
    "status": "tested",
    "testResult": "pass",
    "lastTested": "2025-12-01",
    "nextTest": "2026-06-01",
    "linkedBiaIds": ["bia-1"],
    "attachments": []
  }],
  "exercises": [{
    "id": "ex-1",
    "title": "Tabletop Ransomware",
    "type": "tabletop",
    "date": "2025-09-15",
    "result": "pass",
    "linkedPlanId": "plan-1"
  }]
}
```

---

## Governance (`data/governance.json`)

```json
{
  "reviews": [{
    "id": "rev-1",
    "title": "Management Review 2025",
    "type": "annual",
    "date": "2025-11-15",
    "status": "approved",
    "chair": "Dr. Müller (CEO)",
    "decisions": "…",
    "attachments": [],
    "linkedControls": ["ISO-9.3"]
  }],
  "actions": [{
    "id": "act-1",
    "title": "Penetrationstest durchführen",
    "source": "management_review",
    "priority": "high",
    "status": "in_progress",
    "owner": "CISO",
    "dueDate": "2026-06-30",
    "progress": 40
  }],
  "meetings": [{
    "id": "meet-1",
    "title": "ISMS-Ausschuss Q1/2026",
    "committee": "isms_committee",
    "date": "2026-03-01",
    "approved": true,
    "attachments": []
  }]
}
```


**Maßnahmen (`actions`, V 1.80):** Die Collection `actions` wird nicht mehr in dieser Datei geführt; Governance-Maßnahmen sind
Maßnahmen mit Kennzeichen `governance` im [Maßnahmenregister](#maßnahmenregister-datameasuresjson). Die Felder (`title`, `source`,
`priority`, `owner`, `dueDate`, `progress`, `attachments`, …) bleiben in der Governance-Ansicht unverändert (`owner` = `responsible`).

---

## GDPR (`data/gdpr/*.json`)

Nine sub-modules, each in its own file:

| File | Content |
|---|---|
| `vvt.json` | Verarbeitungsverzeichnis (Art. 30 DSGVO) |
| `av.json` | Auftragsverarbeitungsverträge (Art. 28) |
| `dsfa.json` | Datenschutz-Folgenabschätzungen (Art. 35) |
| `toms.json` | Technische & organisatorische Maßnahmen — seit V 1.80 im [Maßnahmenregister](#maßnahmenregister-datameasuresjson) (Kennzeichen `tom`); die Datei bleibt als Sicherung bestehen |
| `incidents.json` | Datenpannen (Art. 33/34) |
| `dsar.json` | Betroffenenanfragen (Art. 15–22) |
| `dsb.json` | DSB-Kontaktdaten |
| `deletion-log.json` | Art. 17 Löschprotokoll |
| `policies.json` | Datenschutzrichtlinien |

---

## Entities (`data/entities.json`)

```json
[{
  "id": "entity-1",
  "name": "Mustermann AG",
  "short": "MAG",
  "type": "holding",
  "parentId": null,
  "sortOrder": 0
}]
```

---

## Org Settings (`data/org-settings.json`)

Top-level keys: `orgName`, `orgShort`, `ismsScope`, `logoText`, `require2FA`,
`cisoName`, `cisoEmail`, `gdpoName`, `gdpoEmail`, `icsContact`,
`modules` (object, all boolean), `soaFrameworks` (object, all boolean),
`cisoSettings`, `gdpoSettings`, `icsSettings`, `revisionSettings`, `qmSettings`

Das Firmenlogo (ab 1.82.0) liegt nicht in `org-settings.json`, sondern als Datei im Datenverzeichnis: `org-logo.png` oder `org-logo.jpg` plus `org-logo.json` (Typ, Größe in Pixeln, `demo`, `updatedAt`); `.logo_required` ist der Hinweis-Marker nach dem Wechsel in den Produktivbetrieb. Die Einstellungs-Ausgabe nennt es nur als schreibgeschütztes Feld `logo`.

---

## ID Format

All record IDs are generated as:
```js
Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
// example: "lx3k8fab2c"
```
This gives ~36-bit entropy, URL-safe, roughly time-sortable, no external dependency.

---

## Maßnahmenregister (`data/measures.json`)

Ein Bestand für Risiko-Behandlungen, Maßnahmen zu Feststellungen, Governance-Maßnahmen und TOMs (V 1.80). Unter SQL: Tabelle `measures`
(Verknüpfungen und Anhänge als JSON-Text). Beschreibung der Architektur: `ISMS-build-documentation.md`, Kapitel 58.

```json
{
  "id": "meas_mvguknxttncz",
  "ref": "M-016",
  "title": "Mehrfaktor-Authentifizierung für Administratoren",
  "description": "MFA für alle privilegierten Konten.",
  "implementation": "Hardware-Token für Domänen-Admins, App-basiertes MFA für übrige.",
  "responsible": "IT-Sicherheit",
  "dueDate": "2026-11-30", "reviewDate": "2027-05-30", "completedDate": null,
  "status": "in_progress",
  "linkedControls": ["BSI-ISMS.1"],
  "linkedFindings": [],
  "linkedRisks": ["risk_demo_de_006"],
  "linkedPolicies": [], "linkedVvt": [], "applicableEntities": [],
  "tom": false, "category": "", "riskLevel": "", "evidenceNote": "", "retentionRule": "",
  "governance": false, "source": "", "sourceRef": "", "priority": "", "progress": 0, "ownerEmail": "", "entityId": "", "notes": "",
  "attachments": [],
  "createdAt": "", "createdBy": "", "updatedAt": "", "updatedBy": "", "deletedAt": null, "deletedBy": null
}
```

`status`: `planned` · `in_progress` · `implemented` · `verified` · `cancelled`. TOM-Kategorien: `access`, `encryption`, `logging`, `network`,
`application`, `backup`, `organizational`, `training`, `retention`. Anlass (`source`) von Governance-Maßnahmen: `management_review`,
`internal_audit`, `external_audit`, `incident`, `other`; `priority`: `low` · `medium` · `high` · `critical`.
`attachments` wird nur serverseitig geschrieben (Upload-Routen der Governance) und ist über `/measures` nicht änderbar.

**Herkunft** ergibt sich aus den Zuordnungen und Kennzeichen, nicht aus einem eigenen Feld: `linkedRisks` ≠ leer → Behandlung dieses Risikos;
`linkedFindings` ≠ leer → Maßnahme der Feststellung; `governance` → Governance-Maßnahme; `tom` → TOM. Eine Maßnahme kann mehrere Herkünfte haben.

---

## Entity-Relationship Overview

```
Templates ──linkedControls──▶ SoA Controls
SoA Controls ──linkedTemplates──▶ Templates  (bidirectional sync)

Risks ──linkedControls──▶ SoA Controls
Risks ──linkedTemplates──▶ Templates

Assets ──linkedControls──▶ SoA Controls
Assets ──linkedPolicies──▶ Templates
Assets ──entityId──▶ Entities

BCM Plans ──linkedBiaIds──▶ BCM BIA
BCM * ──linkedControls──▶ SoA Controls
BCM * ──linkedPolicies──▶ Templates

Governance * ──linkedControls──▶ SoA Controls
Governance * ──linkedPolicies──▶ Templates
Governance * ──attachments[]──▶ Files (data/governance-files/)

Measures ──linkedControls──▶ SoA Controls
Measures ──linkedFindings──▶ Findings
Measures ──linkedRisks──▶ Risks
Measures ──linkedPolicies──▶ Templates
Measures ──linkedVvt──▶ GDPR VVT
Measures ──applicableEntities[]──▶ Entities

Templates ──applicableEntities[]──▶ Entities
SoA Controls ──applicableEntities[]──▶ Entities
```
