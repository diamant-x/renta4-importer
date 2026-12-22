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
- A fund transfer first requires one exact incoming anchor: transfer-in classification, destination fund, arrival date, and reported destination amount. Eligible outgoing operations are then assigned globally one-to-one for the same source fund within the preceding seven calendar days. Repeated rows remain distinct, and source-amount differences are review evidence/tie-breakers rather than rejection criteria. Deterministic tie-breaking uses date distance, amount difference, and source/transfer row references.
- Wealthfolio requires both conversion legs to use the same account and date. Each matched transfer therefore creates two `ADJUSTMENT` rows (`CONVERSION_OUT` and `CONVERSION_IN`) on the destination/arrival date, sharing a `sourceGroupId`, currency, and zero fees/taxes. No unit price or cash amount is generated. The original source and destination dates, operation labels, amounts, quantities, rows, amount difference, and matching confidence remain in addon metadata and the review table.
- Unmatched or ambiguous transfer operations remain review-only and are never reclassified as cash BUY/SELL trades. Conversion pairs are all-or-nothing: duplicate or invalid validation of either leg prevents both legs from being imported.
- Complete operation trades not uniquely matched to a cash movement or transfer remain available as Wealthfolio drafts for correction. Statement-only fund purchase/sale movements that lack a unique operation record are review-only; they are never converted into placeholder trades.
- Multiple same-day cash rows remain distinct. Ambiguous cash matches are review-only. Repeated fund-transfer rows participate in deterministic one-to-one matching and are not rejected merely because their values repeat.
- Custody fees and associated VAT are separate `FEE` rows; cash withholding is a `TAX` row. Operation commissions are attached as the trade fee and not added again. Withholding without a corresponding cash row is review-only.
- Unrecognized dated cash movements and incomplete fund transfers are shown for review but cannot be imported as activities.
- Generated Renta 4 asset symbols are deterministic from the fund name and editable during review. Editing a fund symbol updates all rows for that fund in the current upload. Map these to your existing Wealthfolio assets where appropriate; otherwise they create separate manual-price assets. No ISIN is inferred.
- The addon asks Wealthfolio to check for duplicates before import and omits detected duplicates. Its occurrence-qualified source IDs are generated from reported rows, not broker-issued transaction IDs. Changes or corrections to source values may look like new transactions; always review overlapping reports.

## Use

1. Install the addon ZIP from Wealthfolio **Settings → Addons → Install from file**.
2. Open **Renta 4 Importer** from the sidebar.
3. Select both workbooks. They are read in the browser; this addon does not log or upload workbook contents.
4. Review the parsed rows, set a destination account, and correct generated fund symbols if needed.
5. Select **Check selected** to validate and surface duplicates, then choose **Import selected**.

Ambiguous complete cash operations are initially deselected and can be explicitly selected for import as DRAFT for later review; Wealthfolio's import API does not expose a separate `needsReview` flag. Drafts must not be treated as confirmed trades. Unmatched transfer rows and rows without the units or price information needed for a valid trade cannot be imported as trades.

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
