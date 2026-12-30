# Renta 4 Importer for Wealthfolio

A Wealthfolio addon that parses either the Renta 4 **Listado de Operaciones de Fondos de Inversión** or **Extractos de Fondos Integrados** operations workbook together with a matching **Extracto de Patrimonio** locally, then imports reviewed activities.

## What the workbooks provide

The addon detects the operations format from the `Operaciones` sheet contents; the filename is not used. Both supported reports replace the operations input, not the statement input.

- **Listado de Operaciones de Fondos de Inversión** retains the established behavior. Fund names appear in section rows; dated operations include operation type, participations (units), gross and net amounts, commission, withholding and status. Prices are not a separate field, so the addon derives a cash-trade unit price from gross amount divided by the reported units. Fund ISINs are not included.
- **Extractos de Fondos Integrados** uses manager and fund section headers. It supplies the fund name, manager, currency, ISIN, `PARTIS`, reported `VALOR PARTI.`, `IMP. BRUTO`, charges, `EFECT. DIVISA`, and `EFECT. EUR`. It has no cash ledger, transfer summary, deposits, withdrawals, custody fees, or account balance.

Integrated `SUSCRIPCIÓN` / `SUSCRIPCIÓN NUEVA` rows are cash BUYs, including a first/new subscription with reported units, NAV, and amount. `REEMBOLSO` / `REEMBOLSO TOTAL` rows are cash SELLs. Integrated `T. ENTRADA (I)` and `T. ENTRADA (I) NUEVA` are transfer-in legs; `T. SALIDA (I)` and `T. SALIDA (I) TOTAL` are transfer-out legs. `VALORACIÓN` and `Valoración Total Fondos` rows are counted in diagnostics and ignored; they do not create trades, positions, zero-value rows, cash movements, or quotes.

The statement has six sheets. The importer uses:

- `Saldo en Divisa`: dated EUR cash movements, including deposits, withdrawals, fund purchase/sale amounts, custody fees, custody VAT, and withholding.
- `Trasp. Fondos`: dated source/destination fund names and transfer amount. This sheet has no quantities.

An `Extracto de Patrimonio` covering the operations period is always required. Other statement sheets contain totals, holdings or transfers still in flight and are not treated as transaction rows. `SALDO ANTERIOR`, `SALDO FINAL`, and `ASIENTO DE APERTURA` are ignored because the importer assumes the preceding complete history is already present; an opening-balance row is not converted into a deposit. Dates are day-first `DD/MM/YYYY` or Excel dates. The statement must identify the report as EUR.

The addon computes operations, statement cash, transfer, and combined statement date ranges. A disjoint integrated-report/statement pair is blocked before mapping rather than generating hundreds of unmatched rows. A partial overlap is allowed with a visible warning for review. Operation gross-currency and gross-EUR amounts must still agree; legacy rows must be validated and contain reported charges, while integrated dated rows are accepted as broker-exported rows without an `Estado` column.

## Mapping and review safeguards

- Deposits and withdrawals map from signed cash movements.
- Legacy BUY/SELL trades require reported operation units and gross amount. The addon uses operation amount divided by units for the execution price and rounds that derived value to ten decimal places.
- Integrated BUY/SELL trades use `VALOR PARTI.` as the reported unit price, never quantity-divided cash. `PARTIS` and NAV can be independently rounded, so the addon preserves the explicit native amount even when it differs from quantity × price. The activity currency and quote currency are the fund's native currency, and the implied FX rate is `EFECT. EUR / EFECT. DIVISA`; EUR funds use FX 1. EUR/account gross remains in metadata for reconciliation.
- A fund transfer first requires one exact incoming anchor: transfer-in classification, destination fund, arrival date, and reported destination amount. Eligible outgoing operations are then assigned globally one-to-one for the same source fund within the preceding seven calendar days. The deterministic augmenting-path assignment can reassign an earlier candidate when needed, repeated rows remain distinct, and source-amount differences are review evidence/tie-breakers rather than rejection criteria. Tie-breaking uses date distance, amount difference, and source/transfer row references.
- Wealthfolio requires both conversion legs to use the same account and date. Each matched transfer therefore creates two `ADJUSTMENT` rows (`CONVERSION_OUT` and `CONVERSION_IN`) on the destination/arrival date, sharing a `sourceGroupId`, currency, and zero fees/taxes. No unit price or cash amount is generated. The original source and destination dates, operation labels, amounts, quantities, rows, amount difference, and matching confidence remain in addon metadata and the review table.
- Conversion legs must also have the same fund quote currency. A cross-currency transfer, including USD→EUR, remains a non-importable review candidate with an explicit explanation. It is never silently accepted as a Wealthfolio conversion and is never rewritten as BUY+SELL cash flow.
- On the fund-mapping step, each foreign-currency fund has an opt-in (off by default) **Record in EUR** checkbox. It restates that fund's purchases, sales and switches with the broker-reported EUR amounts (unit price = EUR amount / units, FX 1), keeping the original values in metadata and activity notes, so a USD→EUR switch imports as EUR→EUR. Currency gains are then not shown separately. Avoid it if Wealthfolio already holds the fund in its original currency.
- Unmatched or ambiguous transfer operations remain review-only and are never reclassified as cash BUY/SELL trades. Conversion pairs are all-or-nothing: duplicate or invalid validation of either leg prevents both legs from being imported.
- Complete operation trades not uniquely matched to a cash movement or transfer remain available as Wealthfolio drafts for correction. Statement-only fund purchase/sale movements that lack a unique operation record are review-only; they are never converted into placeholder trades.
- Fund cash aliases are canonicalized for Unicode, case, whitespace, smart/straight quotes, incidental punctuation, and parenthesized three-letter currency markers anywhere in the display name. Share-class and distribution tokens remain significant.
- Multiple cash operations and statement movements are matched globally one-to-one. Exact canonical aliases are preferred. A constrained abbreviation fallback is eligible only after direction/sign, exact EUR account amount, and a date within three days already agree; its token/prefix similarity must be high and the unique-best margin must clear a fixed threshold. A cash row that lacks a unique winner remains review-only. Close but distinct share classes are rejected, and no operation or cash row can be reused.
- Activity metadata records `exact-alias` or `unique-constrained-fuzzy`, confidence/score/margin, date distance, operation/cash aliases, amount, and source row evidence. Review messages distinguish missing cash matches, unconfirmed currency, ambiguity, and duplicate/overlap risk. A confirmed integrated header currency is never reported as missing merely because the cash name did not reconcile.
- Custody fees and associated VAT are separate `FEE` rows; cash withholding is a `TAX` row. Operation commissions are attached as the trade fee and not added again. Withholding without a corresponding cash row is review-only.
- Unrecognized dated cash movements and incomplete fund transfers are shown for review but cannot be imported as activities.
- Fund identification is keyed by broker identity rather than display name alone. For integrated reports the addon surfaces the manager, broker-provided ISIN, and native currency. Missing or malformed ISINs can be corrected directly in the fund-mapping table. Different share classes with different ISINs remain distinct even when their names are similar.
- For each final valid ISIN, the addon looks for an asset whose symbol is that ISIN among your existing Wealthfolio activities (all accounts). The lookup is local only; no online market-data provider is queried. A unique match reuses its opaque asset ID, preventing duplicate fund assets on future imports. Assets without activities are found through a local `checkImport` preview (nothing is saved), which requires a securities account.
- If no exact existing asset is found or lookup is unavailable, the fund remains a manual asset keyed by the validated ISIN. The broker fund name, native fund currency, and ISIN are retained in the activity metadata; no NAV or market price is invented.
- Only activities whose fund identities are resolved can be selected; unresolved conversions block both legs, while independent cash activities remain selectable. Assets are created or reused during the final approved import, not while selecting a mapping.
- Unmatched transfer operations at the beginning or end of the covered operation/statement periods are labeled as likely incomplete-period conversions and identify the missing transfer leg. They remain non-importable; the addon never recasts an outgoing leg as a sale or synthesizes units, NAV, cash, or an incoming leg. Supply a buffered report containing both legs when available.
- The addon asks Wealthfolio to check for duplicates before import and omits detected duplicates. Its occurrence-qualified source IDs are generated from reported rows, not broker-issued transaction IDs. Integrated rows also carry a canonical cross-format fingerprint. Partial overlap and occurrence-based IDs are visible warnings: a re-export starting mid-series can shift the ordinal of otherwise identical rows, so Wealthfolio duplicate detection is an input to review rather than proof of deduplication. Do not upload legacy and integrated operations reports for overlapping periods together; equivalent rows from both formats are blocked for review because the inputs can otherwise duplicate the same economic activity.
- If the account held positions before the earliest exported transaction, the statement's balances and ignored `VALORACIÓN` rows are not enough to reconstruct the opening lots. Record a separate verified opening-position adjustment in Wealthfolio.

## Use

1. Install the addon ZIP from Wealthfolio **Settings → Addons → Install from file**.
2. Open **Renta 4 Importer** from the sidebar.
3. Select one supported operations workbook and a same-period **Extracto de Patrimonio**. They are read locally; this addon does not upload workbook contents.
4. On **Map funds**, choose the destination account and review the editable ISIN table. Missing or malformed broker ISINs can be corrected before continuing. Existing Wealthfolio activities are read locally to find an asset with the final ISIN. No ISINs or workbook data are sent to online providers by this lookup.
5. Exact existing-asset matches are reused automatically. Otherwise, continue with a manual asset keyed by the validated ISIN. The broker fund name and native currency are retained with the activity and Wealthfolio creates/reuses the asset during the approved import.
6. Review the parsed rows and destination account. Select **Check selected** to validate and surface duplicates, then choose **Import selected**.

Complete cash operations that remain unmatched are initially deselected and can be explicitly selected for import as DRAFT for later review; Wealthfolio's import API does not expose a separate `needsReview` flag. Drafts must not be treated as confirmed trades. Ambiguous alias candidates, unmatched transfer rows, and rows without the units or price information needed for a valid trade cannot be imported as confirmed trades.

Open **Build and import diagnostics** on the upload or review page to verify the running addon. It displays the package version, source revision, production build timestamp, immutable build ID, parser/period counts, cash matching methods, ambiguity counts, boundary-transfer counts, and mapper totals. Compare that build ID with the release artifact metadata when investigating an unexpected result.

The diagnostics section also contains a local cash reconciliation table for each operation. It shows raw and normalized fund names, operation/cash dates and rows, signed movement amount, exact EUR amount, date distance, exact-name and fuzzy scores, and whether each candidate passes all constrained checks. Copy or screenshot this table to report an unmatched fund without sharing the XLS/XLSX file.

## Development

```bash
npm install
npm test
npm run build
npm run bundle
```

`npm run bundle` creates `renta4-importer.zip` with `manifest.json`, `addon.js` and `README.md` at the archive root (no wrapping folder), and `manifest.json` sets `main` to `addon.js`. The bundle step verifies matching package/manifest versions and verifies that the generated JavaScript contains the build ID, source revision, and timestamp embedded in the manifest.

Every push to `main` runs the tests and builds the package. Download the uniquely named `renta4-importer-addon-<commit>` artifact from the successful **Build addon** workflow run. GitHub wraps the uploaded files as a ZIP with `manifest.json`, `addon.js`, and `README.md` at its root, so the download can be selected directly in Wealthfolio. The local `renta4-importer.zip` uses the same root layout.

After installing a new version, open the diagnostics panel and confirm its version and build ID match the downloaded artifact before importing. If the panel still identifies an older build, uninstall that installed copy and install the uniquely named artifact; do not troubleshoot workbook data against an unknown installed module. The build identity is the primary cache/update signal, so blanket cache deletion is not part of the normal installation procedure.

The real-workbook regression test is intentionally opt-in to avoid storing personal exports in the repository:

```bash
R4_OPERATIONS_WORKBOOK=/path/to/fondos.xls \
R4_STATEMENT_WORKBOOK=/path/to/extractosPatrimonio.xls \
npm test -- tests/real-workbooks.test.ts

R4_INTEGRATED_OPERATIONS_WORKBOOK=/path/to/extractosFndIntegrados.xls \
npm test -- tests/real-workbooks.test.ts

R4_2021_INTEGRATED_OPERATIONS_WORKBOOK=/path/to/2021-extractosFndIntegrados.xls \
R4_2021_STATEMENT_WORKBOOK=/path/to/2021-extractosPatrimonio.xls \
npm test -- tests/real-workbooks.test.ts
```

The integrated-only regression asserts the expected operation/identity/valuation counts but does not require transfer or cash matching without a statement from the same period.

When testing the 2021 integrated and same-period statement pair, the combined opt-in regression asserts 108 one-to-one purchase matches and keeps the three incomplete 31 December outgoing legs as non-importable boundary reviews.

### Multi-year imports and fund switches across a year end

Renta 4 exports one year at a time, so a fund switch dated around 31 December has its outgoing leg in one year's report and its incoming leg in the next. Select every operations workbook and every statement workbook in the first screen (multiple files are accepted) and they are merged chronologically, overlapping rows are skipped, and the switch legs are paired in a single run. Wealthfolio requires both conversion legs on one day, so both are posted on the arrival (statement transfer) date; each conversion's note records the fund names, units and both real broker dates. Legs at the very start or end of the merged range stay review-only; add the adjacent year's files to complete them.

To list the conversions per year jump from a folder of exports without sharing them (file names must contain `FndIntegrados` / `Patrimonio`):

```bash
R4_REPORT_DIR=/path/to/exports npm test -- tests/year-jumps.test.ts
```

Tests generate synthetic, anonymized workbooks. Never add broker exports, account-holder information, account codes, real balances, fund holdings, or transaction rows to the repository.

## Reference

The upload/review/import flow and fund mapping screen follow the general Wealthfolio addon UX patterns demonstrated by the separate [DeGiro importer](https://github.com/diamant-x/degiro-importer). It is not a Renta 4 data source and no DeGiro code or data is included here.
