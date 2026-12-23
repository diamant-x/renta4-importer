# Renta 4 Importer for Wealthfolio

A Wealthfolio addon that parses the Renta 4 **Listado de Operaciones de Fondos de Inversión** and **Extracto de Patrimonio** Excel workbooks locally and imports reviewed activities.

## What the workbooks provide

The operations workbook has an `Operaciones` sheet. Fund names appear in section rows; dated operations include operation type, participations (units), gross and net amounts, commission, withholding and status. The importer classifies `SUSCRIPCIÓN` and `REEMBOLSO` as cash trades and `T. ENTRADA` / `T. SALIDA` as transfer legs. Prices are not a separate field, so the addon derives a cash-trade unit price from gross amount divided by the reported units. Fund identifiers such as ISIN are not included.

The statement has six sheets. The importer uses:

- `Saldo en Divisa`: dated EUR cash movements, including deposits, withdrawals, fund purchase/sale amounts, custody fees, custody VAT, and withholding.
- `Trasp. Fondos`: dated source/destination fund names and transfer amount. This sheet has no quantities.

Other sheets contain totals, holdings or transfers still in flight and are not treated as transaction rows. `SALDO ANTERIOR`, `SALDO FINAL`, and `ASIENTO DE APERTURA` are ignored because the importer assumes the preceding complete history is already present; an opening-balance row is not converted into a deposit. Dates are day-first `DD/MM/YYYY` or Excel dates. The statement must identify the report as EUR; that account/report label establishes EUR currency even when an individual fund name has no `(EUR)` suffix. Operation gross-currency and gross-euro amounts must still agree, and only validated operations with reported charges are accepted. Reported unit precision is retained; derived cash-trade unit prices are rounded to ten decimal places and are not broker-reported execution prices.

## Mapping and review safeguards

- Deposits and withdrawals map from signed cash movements.
- BUY/SELL trades require reported operation units and gross amount. The addon uses operation amount divided by units for the execution price.
- A fund transfer first requires one exact incoming anchor: transfer-in classification, destination fund, arrival date, and reported destination amount. Eligible outgoing operations are then assigned globally one-to-one for the same source fund within the preceding seven calendar days. The deterministic augmenting-path assignment can reassign an earlier candidate when needed, repeated rows remain distinct, and source-amount differences are review evidence/tie-breakers rather than rejection criteria. Tie-breaking uses date distance, amount difference, and source/transfer row references.
- Wealthfolio requires both conversion legs to use the same account and date. Each matched transfer therefore creates two `ADJUSTMENT` rows (`CONVERSION_OUT` and `CONVERSION_IN`) on the destination/arrival date, sharing a `sourceGroupId`, currency, and zero fees/taxes. No unit price or cash amount is generated. The original source and destination dates, operation labels, amounts, quantities, rows, amount difference, and matching confidence remain in addon metadata and the review table.
- Unmatched or ambiguous transfer operations remain review-only and are never reclassified as cash BUY/SELL trades. Conversion pairs are all-or-nothing: duplicate or invalid validation of either leg prevents both legs from being imported.
- Complete operation trades not uniquely matched to a cash movement or transfer remain available as Wealthfolio drafts for correction. Statement-only fund purchase/sale movements that lack a unique operation record are review-only; they are never converted into placeholder trades.
- Multiple cash operations and statement movements are matched globally one-to-one by exact normalized fund, operation/category, exact amount, and nearest date within three days. Stable row/source IDs resolve exact ties. Matches in the two October duplicate-date patterns are therefore assigned rather than left as ambiguous.
- Custody fees and associated VAT are separate `FEE` rows; cash withholding is a `TAX` row. Operation commissions are attached as the trade fee and not added again. Withholding without a corresponding cash row is review-only.
- Unrecognized dated cash movements and incomplete fund transfers are shown for review but cannot be imported as activities.
- Fund identification requires an explicit choice for each broker label: a confirmed ISIN, an existing Wealthfolio asset, or a custom symbol. A confirmed ISIN is used as the symbol for a manual-price asset; it is **not** a Wealthfolio asset ID and does not guarantee automatic price updates or matching to an existing asset. Select an existing asset explicitly to avoid creating a separate one.
- Candidate name search uses [FundFacts](https://fundfactsapi.com/docs/endpoints) with your own API key. Its search is limited to funds already loaded by the provider, so some funds may not be found. Results are suggestions, not verified matches: check the exact share class, currency, accumulation/distribution policy, and ISIN against your broker or the fund manager. A valid ISIN check digit does not confirm the fund identity.
- Existing or custom `R4-*` symbols remain available as a fallback. Only activities whose fund identities are resolved can be selected; unresolved conversions block both legs, while independent cash activities remain selectable. Assets are created or reused during the final approved import, not when selecting an ISIN.
- The addon asks Wealthfolio to check for duplicates before import and omits detected duplicates. Its occurrence-qualified source IDs are generated from reported rows, not broker-issued transaction IDs. Changes or corrections to source values may look like new transactions; always review overlapping reports.

## Use

1. Install the addon ZIP from Wealthfolio **Settings → Addons → Install from file**.
2. Open **Renta 4 Importer** from the sidebar.
3. Select both workbooks. They are read locally; this addon does not upload workbook contents.
4. On **Identify funds**, optionally save your own FundFacts API key in the system keyring and search each fund. Search text can reveal your holdings and is sent only when you choose to search. Wealthfolio's existing-asset search may also send the text to its configured market-data provider. No workbook rows, account details, amounts, or dates are sent by this addon.
5. Confirm a candidate ISIN, enter an ISIN manually, select an existing Wealthfolio asset, or choose a custom manual-price symbol for each fund. The generated `R4-*` symbol can be used as the custom fallback. The unofficial Morningstar endpoint is not used because authorization for automated use has not been established.
6. Review the parsed rows and destination account. Select **Check selected** to validate and surface duplicates, then choose **Import selected**.

Complete cash operations that remain unmatched are initially deselected and can be explicitly selected for import as DRAFT for later review; Wealthfolio's import API does not expose a separate `needsReview` flag. Drafts must not be treated as confirmed trades. Unmatched transfer rows and rows without the units or price information needed for a valid trade cannot be imported as trades.

Open **Build and import diagnostics** on the upload or review page to verify the running addon. It displays the package version, source revision, production build timestamp, immutable build ID, parser counts, and mapper counts. Compare that build ID with the release artifact metadata when investigating an unexpected result.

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
```

Tests generate synthetic, anonymized workbooks. Never add broker exports, account-holder information, account codes, real balances, fund holdings, or transaction rows to the repository.

## Reference

The upload/review/import flow follows the general Wealthfolio addon UX patterns demonstrated by the separate [DeGiro importer](https://github.com/shuisman/degiro-importer). It is not a Renta 4 data source and no DeGiro code or data is included here.
