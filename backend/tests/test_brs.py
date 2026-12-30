"""BRS reconciliation: AI settings are admin-only and keys never leave the
server; the prompt library is shared; runs belong to the user who started
them. The AI engines themselves are stubbed -- no test calls Claude or Gemini."""
import time

import pytest

from app import brs_engine, crud
from app.core import secrets


def _wait(client, run_id, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/api/brs/runs/{run_id}").get_json()
        if body["status"] != "running":
            return body
        time.sleep(0.05)
    raise AssertionError("run did not finish")


@pytest.fixture()
def claude_key(db):
    crud.save_ai_key(db, "claude", "sk-ant-test-key", "admin")
    return "sk-ant-test-key"


# ------------------------------------------------------------ AI settings

def test_ai_settings_are_admin_only(client_for):
    user = client_for("user")
    assert user.get("/api/settings/ai").status_code == 403
    assert user.put("/api/settings/ai/keys/claude", json={"key": "sk-ant-x"}).status_code == 403
    assert user.delete("/api/settings/ai/keys/claude").status_code == 403
    assert user.post("/api/settings/ai/test/claude").status_code == 403


def test_a_saved_key_is_encrypted_and_never_returned(client_for, db):
    from app.models import AppSetting

    admin = client_for("admin")
    res = admin.put("/api/settings/ai/keys/claude", json={"key": "  sk-ant-secret-123 \n"})
    assert res.status_code == 200
    assert "sk-ant-secret-123" not in res.get_data(as_text=True)
    assert res.get_json()["keys"]["claude"] == {
        "saved": True, "readable": True,
        "updatedBy": res.get_json()["keys"]["claude"]["updatedBy"],
        "updatedAt": res.get_json()["keys"]["claude"]["updatedAt"],
    }

    db.expire_all()
    stored = db.get(AppSetting, "ai.claude_api_key").value
    assert "sk-ant-secret-123" not in stored
    assert secrets.decrypt(stored) == "sk-ant-secret-123"
    assert "sk-ant-secret-123" not in admin.get("/api/settings/ai").get_data(as_text=True)


def test_a_key_pasted_into_the_wrong_card_is_rejected(client_for):
    admin = client_for("admin")
    res = admin.put("/api/settings/ai/keys/claude", json={"key": "AIzaSomething"})
    assert res.status_code == 422
    assert "Gemini" in res.get_json()["detail"]


def test_a_key_saved_under_another_secret_key_reads_as_unreadable(db, monkeypatch):
    crud.save_ai_key(db, "gemini", "AIza-old", "admin")
    monkeypatch.setattr(secrets.settings, "SECRET_KEY", "rotated")
    assert crud.get_ai_key(db, "gemini") is None
    assert crud.ai_settings_dict(db)["keys"]["gemini"]["readable"] is False


def test_ai_config_validates_choices(client_for):
    admin = client_for("admin")
    assert admin.put("/api/settings/ai", json={"claudeModel": "gpt-4"}).status_code == 422
    assert admin.put("/api/settings/ai", json={"claudeEffort": "low"}).status_code == 422
    res = admin.put("/api/settings/ai", json={
        "claudeModel": "claude-sonnet-5-5", "claudeEffort": "xhigh", "claudeFallback": False,
        "geminiModel": "models/gemini-2.5-flash", "defaultProvider": "gemini",
    })
    assert res.status_code == 200
    body = res.get_json()
    assert (body["claudeModel"], body["claudeEffort"], body["claudeFallback"]) == ("claude-sonnet-5-5", "xhigh", False)
    assert body["geminiModel"] == "gemini-2.5-flash"
    assert body["defaultProvider"] == "gemini"


def test_engines_report_configured_without_keys(client_for, claude_key):
    body = client_for("user").get("/api/brs/engines").get_json()
    assert body["engines"]["claude"]["configured"] is True
    assert body["engines"]["gemini"]["configured"] is False
    assert claude_key not in str(body)


# ------------------------------------------------------------ prompt library

def test_the_starters_are_seeded_once(client_for, db):
    prompts = client_for("user").get("/api/brs/prompts").get_json()["prompts"]
    assert [p["id"] for p in prompts] == [f"default-{i}" for i in range(1, 6)]
    assert all(p["isDefault"] for p in prompts)

    crud.delete_brs_prompt(db, crud.get_brs_prompt(db, "default-3"))
    crud.seed_brs_prompts(db)
    assert crud.get_brs_prompt(db, "default-3") is None


def test_users_can_read_the_library_but_only_admins_change_it(client_for):
    user, admin = client_for("user"), client_for("admin")
    assert user.get("/api/brs/prompts").status_code == 200

    payload = {"name": "HDFC", "text": "rules", "bank": "HDFC Bank"}
    assert user.post("/api/brs/prompts", json=payload).status_code == 403
    assert user.put("/api/brs/prompts/default-1", json=payload).status_code == 403
    assert user.post("/api/brs/prompts/import", json=[payload]).status_code == 403
    assert user.delete("/api/brs/prompts/default-1").status_code == 403
    assert user.post("/api/brs/prompts/restore-defaults").status_code == 403

    created = admin.post("/api/brs/prompts", json=payload)
    assert created.status_code == 201
    prompt = created.get_json()
    assert prompt["project"] == "All projects"
    edited = admin.put(f"/api/brs/prompts/{prompt['id']}", json={**prompt, "text": "new rules"})
    assert edited.get_json()["text"] == "new rules"
    assert admin.post("/api/brs/prompts", json={"name": "", "text": "x"}).status_code == 422
    assert admin.delete(f"/api/brs/prompts/{prompt['id']}").status_code == 200


def test_restore_overwrites_edited_starters(client_for, db):
    admin = client_for("admin")
    admin.get("/api/brs/prompts")
    admin.put("/api/brs/prompts/default-1", json={"name": "mine", "text": "changed"})
    admin.post("/api/brs/prompts/restore-defaults")
    db.expire_all()
    assert crud.get_brs_prompt(db, "default-1").name.startswith("RBL Bank")


def test_import_updates_by_id_and_adds_the_rest(client_for):
    admin = client_for("admin")
    admin.get("/api/brs/prompts")
    res = admin.post("/api/brs/prompts/import", json=[
        {"id": "default-2", "name": "Renamed", "text": "t"},
        {"id": "p-abc", "name": "From the old tool", "text": "t", "isDefault": False},
        {"name": "no text"},
    ])
    body = res.get_json()
    assert (body["added"], body["updated"], body["skipped"]) == (1, 1, 1)
    names = {p["id"]: p["name"] for p in body["prompts"]}
    assert names["default-2"] == "Renamed"
    assert names["p-abc"] == "From the old tool"


# ------------------------------------------------------------ runs

RESULT = {"title": "T", "subtitle": "S", "matched": [], "only_in_sap": [], "only_in_bank": [],
          "sap_line_detail": [], "bank_debits": {"count": 0, "amount": 0, "description": ""},
          "matching_logic": []}


def _start(client, **overrides):
    payload = {"provider": "claude", "promptId": "default-1", "sapFileName": "SAP_x.xlsx",
               "sapText": "R1 | Amount", "bankFileName": "Bank_x.xls", "bankText": "R1 | Deposit Amt"}
    payload.update(overrides)
    return client.post("/api/brs/runs", json=payload)


def test_a_run_sends_the_playbook_and_returns_the_parsed_result(client_for, claude_key, monkeypatch):
    seen = {}

    def fake_claude(run, config, user_message):
        seen.update(config=config, message=user_message)
        run.chars = 10
        return '{"title": "T", "subtitle": "S", "matched": [], "only_in_sap": [], "only_in_bank": [], ' \
               '"sap_line_detail": [], "bank_debits": {"count": 0, "amount": 0, "description": ""}, ' \
               '"matching_logic": []}', {"input": 5, "output": 7}, "claude-opus-5-5"

    monkeypatch.setattr(brs_engine, "_run_claude", fake_claude)
    user = client_for("user")
    user.get("/api/brs/prompts")
    res = _start(user, extraInstructions="Treat cheque 1 as cleared")
    assert res.status_code == 202
    body = _wait(user, res.get_json()["id"])

    assert body["status"] == "done"
    assert body["result"] == RESULT
    assert body["usage"] == {"input": 5, "output": 7}
    assert seen["config"]["key"] == claude_key
    assert seen["config"]["effort"] == "high" and seen["config"]["fallback"] is True
    assert "## Reconciliation playbook: RBL Bank" in seen["message"]
    assert "Treat cheque 1 as cleared" in seen["message"]
    assert '## FILE A – SAP extract: "SAP_x.xlsx"' in seen["message"]


def test_invalid_json_from_the_model_is_reported(client_for, claude_key, monkeypatch):
    monkeypatch.setattr(brs_engine, "_run_claude", lambda run, c, m: ("not json", {}, "m"))
    user = client_for("user")
    user.get("/api/brs/prompts")
    body = _wait(user, _start(user).get_json()["id"])
    assert body["status"] == "error"
    assert "valid JSON" in body["error"]


def test_a_run_needs_a_key_a_prompt_and_both_files(client_for, monkeypatch):
    user = client_for("user")
    user.get("/api/brs/prompts")
    assert "API key" in _start(user).get_json()["detail"]
    assert _start(user, bankText="").status_code == 422
    assert _start(user, provider="openai").status_code == 422


def test_runs_are_private_to_their_owner_and_cancellable(client_for, claude_key, monkeypatch):
    def slow(run, config, message):
        while not run.cancel.is_set():
            time.sleep(0.02)
        raise brs_engine.RunCancelled()

    monkeypatch.setattr(brs_engine, "_run_claude", slow)
    owner, other = client_for("user"), client_for("user")
    owner.get("/api/brs/prompts")
    run_id = _start(owner).get_json()["id"]

    assert _start(owner).status_code == 409  # one at a time
    assert other.get(f"/api/brs/runs/{run_id}").status_code == 404
    assert other.delete(f"/api/brs/runs/{run_id}").status_code == 404

    assert owner.delete(f"/api/brs/runs/{run_id}").get_json()["status"] == "cancelled"
    assert _wait(owner, run_id)["status"] == "cancelled"


def test_gemini_schema_is_the_openapi_subset():
    from app.brs_prompts import REPORT_SCHEMA, to_gemini_schema

    schema = to_gemini_schema(REPORT_SCHEMA)
    assert schema["type"] == "OBJECT"
    assert "additionalProperties" not in str(schema)
    assert schema["properties"]["matched"]["items"]["properties"]["sap_amount"] == {"type": "NUMBER"}
