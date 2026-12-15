# Renta 4 Importer for Wealthfolio

A Wealthfolio addon that parses the Renta 4 **Listado de Operaciones de Fondos de Inversión** and **Extracto de Patrimonio** Excel workbooks locally and imports reviewed activities.

## What the workbooks provide

The operations workbook has an `Operaciones` sheet. Fund names appear in section rows; dated operations include operation type, participations (units), gross amount, commission, withholding and status. Prices are not a separate field, so the addon derives unit price as gross amount divided by the reported units. Fund identifiers such as ISIN are not included.

The statement has six sheets. The importer uses:

- `Saldo en Divisa`: dated EUR cash movements, including deposits, withdrawals, fund purchase/sale amounts, custody fees, custody VAT, and withholding.
- `Trasp. Fondos`: dated source/destination fund names and transfer amount. This sheet has no quantities.

Other sheets contain totals, holdings or transfers still in flight and are not treated as transaction rows. Opening and closing balances are ignored. Dates are day-first `DD/MM/YYYY` or Excel dates. The statement must identify its amounts as EUR; operation gross currency and euro amounts must agree, and only validated operations with reported charges are accepted. Fund sections without an explicit EUR share-class label remain drafts for currency review. Reported unit precision is retained; derived unit prices are rounded to ten decimal places and are not broker-reported execution prices.

## Mapping and review safeguards

- Deposits and withdrawals map from signed cash movements.
- BUY/SELL trades require reported operation units and gross amount. The addon uses operation amount divided by units for the execution price.
- A fund transfer becomes a paired Wealthfolio `ADJUSTMENT` conversion only when one outgoing and one incoming transfer operation uniquely match its funds and amount (within EUR 0.02). The incoming operation must be on the transfer date and the outgoing operation on or up to seven calendar days before it; both need confirmed EUR fund labels and no operation charges. Wealthfolio requires a single date for both legs, so both use the transfer completion date, not necessarily the actual outgoing execution date. Paired rows share a `sourceGroupId`.
- Complete operation trades not uniquely matched to a cash movement or transfer remain available as Wealthfolio drafts for correction. Statement-only fund purchase/sale movements that lack a unique operation record are review-only; they are never converted into placeholder trades.
- Multiple same-day rows remain distinct. If a match has multiple candidates, the addon does not merge or guess. Indistinguishable repeated source rows are review-only: without a broker transaction ID they cannot be reliably deduplicated across overlapping partial reports.
- Custody fees and associated VAT are separate `FEE` rows; cash withholding is a `TAX` row. Operation commissions are attached as the trade fee and not added again. Withholding without a corresponding cash row is review-only.
- Unrecognized dated cash movements and incomplete fund transfers are shown for review but cannot be imported as activities.
- Generated Renta 4 asset symbols are deterministic from the fund name and editable during review. Editing a fund symbol updates all rows for that fund in the current upload. Map these to your existing Wealthfolio assets where appropriate; otherwise they create separate manual-price assets. No ISIN is inferred.
- The addon asks Wealthfolio to check for duplicates before import and omits detected duplicates. Its source IDs are generated from reported values, not broker-issued transaction IDs. Changes or corrections to source values may look like new transactions; always review overlapping reports.

## Use

1. Install the addon ZIP from Wealthfolio **Settings → Addons → Install from file**.
2. Open **Renta 4 Importer** from the sidebar.
3. Select both workbooks. They are read in the browser; this addon does not log or upload workbook contents.
4. Review the parsed rows, set a destination account, and correct generated fund symbols if needed.
5. Select **Check selected** to validate and surface duplicates, then choose **Import selected**.

Ambiguous complete operations are initially deselected and can be explicitly selected for import as DRAFT for later review; Wealthfolio's import API does not expose a separate `needsReview` flag. Drafts must not be treated as confirmed trades. Rows without the units or price information needed for a valid trade cannot be imported as trades.

## Development

```bash
npm install
npm test
npm run build
npm run bundle
```

`npm run bundle` creates `renta4-importer.zip` with `manifest.json`, `addon.js` and `README.md` at the archive root (no wrapping folder), and `manifest.json` sets `main` to `addon.js`.

Every push to `main` runs the tests and builds `renta4-importer.zip`. Download `renta4-importer-addon` from the successful **Build addon** workflow run's **Artifacts** section in GitHub Actions. GitHub wraps the downloaded artifact as a ZIP with `manifest.json`, `addon.js`, and `README.md` at its root, so the downloaded archive can be selected directly in Wealthfolio. The local `renta4-importer.zip` is also built with that same root layout.

Tests generate synthetic, anonymized workbooks. Never add broker exports, account-holder information, account codes, real balances, fund holdings, or transaction rows to the repository.

## Reference

The upload/review/import flow follows the general Wealthfolio addon UX patterns demonstrated by the separate [DeGiro importer](https://github.com/shuisman/degiro-importer). It is not a Renta 4 data source and no DeGiro code or data is included here.
