"""
BRS (Bank <-> SAP reconciliation) prompts and output schema.

Ported verbatim from the single-file "BRS Automation" tool. They live on the
server now rather than in the browser because the AI call is made from here:
the system prompt and schema are fixed, so a run can only ever be a
reconciliation, whoever calls the endpoint.

The app computes every total in the browser from the rows the model returns
(frontend/src/lib/brs.js), so the model is only asked for rows.
"""

# ---------------------------------------------------------------------------
# Core instructions sent as the system prompt on every run (Claude and Gemini).
# ---------------------------------------------------------------------------
SYSTEM_PROMPT = """You are a bank reconciliation (BRS) specialist working for the accounts team of an Indian real-estate developer. Each month the team reconciles customer collections recorded in SAP against the bank statement of the project's collection account.

You receive two source files, extracted cell by cell from Excel:
- FILE A – SAP customer-receipt line items. The amount to reconcile is the column named "Amount".
- FILE B – the bank account statement. The amount to reconcile is the column named "Deposit Amt" (credits). The "Withdrawl Amt" column holds debits.
Each line of an extract is "R<excel row number>" followed by the row's cell values separated by " | ". Empty columns have been removed. Column names stay the same from month to month, but the position of the header row, the account-detail block above it and the narration style can change.

The user message contains a reconciliation playbook (the matching rules for this project or bank), optional extra instructions for this run, and the two extracts. Reconcile the files following the playbook and return the result as JSON matching the provided schema. An application converts your JSON into a 6-sheet Excel report and computes every total, difference and summary figure itself from your rows, so the rows need to be complete and the amounts exact; you don't need to calculate totals.

Rules that always apply (a playbook can add rules but not remove these):
1. Coverage. Every bank credit (a transaction row with a non-zero Deposit Amt) appears exactly once: either inside a "matched" row or in "only_in_bank". Every SAP receipt line appears exactly once in "sap_line_detail", and also exactly once in either a "matched" row (via sap_doc_nos) or "only_in_sap". Never use one bank credit or one SAP line in two places.
2. Ignore rows that are not transactions: titles, headers, account-detail blocks, statement summaries, opening/closing balances, and total/subtotal rows (for example a SAP row that has an Amount but no Document Number).
3. Bank debits (Withdrawl Amt) are not compared with SAP. Report their count and total in "bank_debits", with a one-line description of what they are (e.g. escrow sweeps).
4. Amounts: copy them exactly as plain numbers (no thousands separators, no rounding). Never invent a transaction, reference or amount.
5. Dates: write every date as DD-MM-YYYY, or "" when not available. Statement dates such as 30/11/2026 are day/month/year.
6. Grouping. When several SAP lines with the same reference together make up one bank credit, put them in one "matched" row: sap_doc_nos = the document numbers comma-separated, sap_lines = how many lines, sap_amount = their sum, sap_posting_dates = the distinct posting dates comma-separated.
7. Deviations. A matched pair whose amounts differ stays in "matched" (the application moves it to the "amounts differ" sheet). Its observation must give the likely cause (bank charges, TDS, short/excess receipt, wrong amount keyed in SAP, partial posting, etc.) and the entry or follow-up needed to reconcile it.
8. Every "only_in_sap" and "only_in_bank" row needs an observation with the probable reason (cheque not yet cleared, posted in another period, deposited to a different account, not yet booked in SAP, token/test credit, possible duplicate...) and the recommended action. Keep observations to one or two sentences written for an accounts executive. For matched rows whose amounts agree, leave observation "" unless something deserves attention (bank-name mismatch, weak match on amount/date only, type mismatch).
9. date_check compares the SAP posting date with the bank transaction date: "Same date", "Bank N day(s) after SAP" or "Bank N day(s) before SAP" (when a group has several posting dates, use the latest).
10. ref_type is one of RTGS, NEFT, IMPS, UPI, CHQ, CASH, OTHER. ref_no is the normalised reference used as the matching key (digits only, leading zeros removed) or "" if there is none.
11. If a match is uncertain, still decide, say so in the observation, and describe the judgment in matching_logic.
12. matching_logic: 4–8 short statements describing the keys and rules you actually applied to these files and any judgment calls, so a reviewer can follow your work.
13. title: "<Project name> - Collection Reconciliation, <Month YYYY>" taken from the files. subtitle: 'File A: <SAP file name> (SAP customer receipts, "Amount")   |   File B: <bank file name> (<Bank name> statement A/c <account no.>, "Deposit Amt")'.
14. For "sap_line_detail": bank_txn_date / bank_details / bank_deposit_whole describe the whole bank credit the line is matched to (bank_deposit_whole = 0 and the bank fields "" when the line is unmatched). status is exactly one of "Matched - amount agrees", "Matched - amount differs", "Only in File A"."""


# ---------------------------------------------------------------------------
# JSON schema for the structured output.
# ---------------------------------------------------------------------------
_STR = {"type": "string"}
_NUM = {"type": "number"}
_INT = {"type": "integer"}


def _obj(props: dict) -> dict:
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


def _arr(props: dict) -> dict:
    return {"type": "array", "items": _obj(props)}


REPORT_SCHEMA = _obj({
    "title": _STR,
    "subtitle": _STR,
    "matched": _arr({
        "ref_type": _STR, "ref_no": _STR, "sap_assignment": _STR, "sap_doc_nos": _STR, "sap_lines": _INT,
        "sap_posting_dates": _STR, "sap_bank_text": _STR, "sap_customer": _STR, "sap_amount": _NUM,
        "bank_txn_date": _STR, "bank_details": _STR, "bank_deposit": _NUM, "date_check": _STR, "observation": _STR,
    }),
    "only_in_sap": _arr({
        "doc_no": _STR, "doc_type": _STR, "doc_date": _STR, "posting_date": _STR, "assignment": _STR,
        "ref_type": _STR, "ref_no": _STR, "sap_bank_text": _STR, "customer": _STR, "amount": _NUM, "observation": _STR,
    }),
    "only_in_bank": _arr({
        "txn_date": _STR, "details": _STR, "ref_type": _STR, "ref_no": _STR, "deposit": _NUM, "observation": _STR,
    }),
    "sap_line_detail": _arr({
        "doc_no": _STR, "posting_date": _STR, "assignment": _STR, "sap_bank_text": _STR, "amount": _NUM,
        "bank_txn_date": _STR, "bank_details": _STR, "bank_deposit_whole": _NUM, "status": _STR,
    }),
    "bank_debits": _obj({"count": _INT, "amount": _NUM, "description": _STR}),
    "matching_logic": {"type": "array", "items": _STR},
})


def to_gemini_schema(schema: dict) -> dict:
    """Gemini's responseSchema is an OpenAPI subset: upper-case types and no
    additionalProperties."""
    out: dict = {"type": str(schema["type"]).upper()}
    if "properties" in schema:
        out["properties"] = {k: to_gemini_schema(v) for k, v in schema["properties"].items()}
        out["required"] = schema.get("required") or list(schema["properties"])
        out["propertyOrdering"] = list(schema["properties"])
    if "items" in schema:
        out["items"] = to_gemini_schema(schema["items"])
    return out


def build_user_message(prompt: dict, extra: str, sap_name: str, sap_text: str,
                       bank_name: str, bank_text: str) -> str:
    """The user turn, laid out exactly as the original tool sent it."""
    return (
        f"## Reconciliation playbook: {prompt['name']} (project: {prompt['project']}; bank: {prompt['bank']})\n"
        f"{prompt['text']}\n\n"
        f"## Additional instructions for this run\n"
        f"{extra.strip() or 'None.'}\n\n"
        f"## FILE A – SAP extract: \"{sap_name}\"\n"
        f"{sap_text}\n\n"
        f"## FILE B – Bank statement: \"{bank_name}\"\n"
        f"{bank_text}\n\n"
        "Reconcile File A against File B following the playbook and the core rules, and return the JSON."
    )


# ---------------------------------------------------------------------------
# The five starter prompts, seeded into the library on first use.
# ---------------------------------------------------------------------------
DEFAULT_PROMPTS = [
    {
        "id": "default-1",
        "name": "RBL Bank – standard reference match",
        "project": "The Park Unizen",
        "bank": "RBL Bank",
        "description": "Monthly BRS for an RBL collection account: match on payment type + reference number, combine split SAP lines.",
        "text": """Match bank credits to SAP receipts by payment reference. This is the standard monthly BRS for collection accounts held with RBL Bank.

Reference key = payment type + reference number.
- SAP side: the "Assignment" column holds the reference, e.g. "RTGS - 432630", "NEFT - 124658", "IMPS - 337482", or a bare cheque number such as "000441" (a bare number means a cheque, type CHQ).
- Bank side ("Transaction Details" narration):
  • RTGS/<UTR>/... and NEFT/<UTR>/... → type RTGS or NEFT; reference = last 6 digits of the UTR (e.g. RTGS/ICICH26334432630/... → 432630).
  • IMPS <RRN> FROM ... → type IMPS; reference = last 6 digits of the RRN.
  • CHQ DEP/<cheque no>/... → type CHQ; reference = the cheque number.
  • Ignore leading zeros on both sides (000441 = 441).
- The type should agree too. If the number and amount agree but the type differs, accept the match and mention it in the observation.

Grouping: SAP often splits one bank credit into several lines with the same Assignment (for example 247,500 + balance). Sum the SAP lines sharing a key before comparing, and report them as one matched row.

Cross-check each match: the bank in SAP "Text" should agree with the remitter bank code in the narration (ICIC = ICICI BANK, HDFC = HDFC BANK, KKBK = KOTAK MAHINDRA BANK, IOBA = INDIAN OVERSEAS BANK, KVBL = THE KARUR VYSYA BANK, SBIN = STATE BANK OF INDIA, UTIB = AXIS BANK). Note any disagreement in the observation.

Scope: compare only Deposit Amt (credits). ESCROWFUNDTRANSFER withdrawals are sweeps to the escrow accounts and have no SAP receipt; count them as bank debits only.

For SAP items with no bank credit, look at the document and posting dates: a cheque posted near month-end is probably not yet cleared; a document dated outside the statement period, or a token amount such as INR 1, should be called out as such.""",
    },
    {
        "id": "default-2",
        "name": "Any bank – auto-detect statement layout",
        "project": "All projects",
        "bank": "Any bank",
        "description": "When the bank statement comes from another bank or the export layout/narration style has changed.",
        "text": """Use this when the bank statement comes from a different bank or export layout than usual. The column names "Deposit Amt" (bank) and "Amount" (SAP) are unchanged, but the header row position, the account-detail block and the narration style may differ.

1. Locate the transaction table yourself: find the row containing "Deposit Amt" and treat the rows below it as transactions until the table ends (a blank stretch, a "Statement Summary" / "Total" / "Closing Balance" line, or a new header). Ignore the account-detail block above it.
2. Before matching, work out how this bank writes references in its narrations. Common Indian formats:
   • HDFC: "NEFT CR-ICIC0000001-NAME-<UTR>", "RTGS CR-...-<UTR>", "IMPS-<RRN>-NAME", "CHQ DEP - <no>", "CLG/<no>"
   • ICICI: "NEFT-<UTR>-NAME", "RTGS-<UTR>-NAME", "MMT/IMPS/<RRN>/...", "CLG/<cheque no>/..."
   • SBI: "BY TRANSFER-NEFT*<IFSC>*<UTR>*NAME", "DEP TFR ...", "CHEQUE DEPOSIT <no>"
   • Axis: "NEFT/<UTR>/NAME/BANK", "IMPS/P2A/<RRN>/...", "BRN-CLG-CHQ <no>"
   • UPI: "UPI/<12-digit RRN>/NAME/..." → type UPI
   Extract type + reference and compare the last 6 digits with the SAP "Assignment" (leading zeros ignored). If the statement has a separate "Cheque ID" / "Chq No" column, prefer it over the narration for cheques.
3. Sum SAP lines that share the same Assignment before comparing.
4. If a reference can't be read from a narration, fall back to an exact amount match within ±3 days of the SAP posting date, but only when exactly one candidate exists; write "matched on amount and date only" in the observation.
5. In matching_logic, describe the narration patterns you found in this file, so the user can save them as a bank-specific prompt later.""",
    },
    {
        "id": "default-3",
        "name": "Amount & date fallback matching",
        "project": "All projects",
        "bank": "Any bank",
        "description": "When SAP Assignment is blank or doesn't carry the bank reference (manual postings).",
        "text": """Use this when the SAP "Assignment" is blank, inconsistent, or doesn't carry the bank reference (manual postings, receipts keyed from customer advices instead of the bank statement).

Match in passes; each pass only looks at items still unmatched:
1. Reference pass: payment type + last 6 digits of the reference (leading zeros ignored), SAP lines with the same Assignment summed.
2. Exact amount + same date: SAP Amount equals Deposit Amt and the SAP posting date equals the bank transaction date.
3. Exact amount within ±5 calendar days (cheques and weekend credits often land 1–3 days apart). If several candidates qualify, prefer the closest date, then the one whose payer name in the narration resembles the SAP customer/text; if still tied, leave them unmatched and explain why.
4. Near amount: amounts differ by at most INR 100 or 0.1%, with the same payer or same reference → report as a matched pair with a difference (likely bank charges or rounding), giving the probable cause and the entry needed.

For every match made in passes 2–4, set ref_type/ref_no from whichever side carries a reference, and say in the observation which pass made the match, so a reviewer can check the weaker matches first.""",
    },
    {
        "id": "default-4",
        "name": "Split & combined receipts",
        "project": "All projects",
        "bank": "Any bank",
        "description": "Customers paying one instalment in several transfers, or one transfer covering several SAP lines.",
        "text": """Use this for projects where customers pay one instalment through several transfers, or one transfer covers several units or instalments, so items don't line up one-to-one.

Start with plain reference matching (payment type + last 6 digits of the reference, leading zeros ignored, SAP lines sharing an Assignment summed). Group only the items still unmatched after that:
- One bank credit ↔ several SAP lines: SAP lines with the same Assignment, or the same customer / offset account posted within ±2 days, whose sum equals one bank credit → one matched row listing all document numbers (sap_lines = number of lines).
- Several bank credits ↔ one SAP line: credits from the same payer (same name in the narration) within ±3 days whose sum equals one SAP amount → one matched row with the narrations joined by " + " in bank_details, the date of the last credit as bank_txn_date, and bank_deposit = their sum. Explain the grouping in the observation.
- Try combinations of up to 4 items, and only within the same payer. A coincidental sum across unrelated payers is worse than leaving the items unmatched.
- In sap_line_detail, every SAP line of a group carries the same bank details and the whole grouped credit amount.""",
    },
    {
        "id": "default-5",
        "name": "Month-end cut-off & exceptions audit",
        "project": "All projects",
        "bank": "Any bank",
        "description": "Month-end close / audit: classify every unreconciled item with a reason and the next step.",
        "text": """Use this for month-end closing or audit review, when every unreconciled item needs a clear reason and next step.

Run the standard reference match first (payment type + last 6 digits of the reference, leading zeros ignored; SAP lines sharing an Assignment summed). Then examine the exceptions:
- Cheques in SAP not credited in the bank: if the SAP posting date falls in the last 3 working days of the statement period, classify as "Cheque deposited, not yet cleared – expect credit in next month's statement"; otherwise "Cheque not found – check whether it was deposited into another account or returned".
- Returned or dishonoured cheques: narrations such as "CHQ RET", "RETURN", "DISHONOUR", "REV" – link them to the original credit and SAP receipt and recommend reversing the SAP receipt.
- Other periods: SAP document or posting dates outside the statement period → say which period the item belongs to.
- Token or test amounts (e.g. INR 1, INR 10): flag as likely account-validation credits.
- Duplicates: the same reference, or the same amount + date + payer, appearing twice on either side → flag as a possible double posting.
- Bank credits not in SAP: name the likely customer from the narration and recommend booking the receipt.
- Bank-name check: the bank in SAP "Text" should match the remitter bank code in the narration (ICIC, HDFC, KKBK, IOBA, KVBL, SBIN, UTIB...); report mismatches in the observation.""",
    },
]
