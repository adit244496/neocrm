"""Roles: a role is a set of sidebar pages, the API enforces it, and holding
User Management never lets anyone raise their own access."""
import pytest

from app import crud


def _role(db, name, pages):
    return crud.save_role(db, None, name=name, description="", permissions=pages)


# ------------------------------------------------------------ the roles API

def test_only_administrators_manage_roles(client_for):
    viewer = client_for("user")
    assert viewer.get("/api/roles").status_code == 403
    assert viewer.post("/api/roles", json={"name": "X", "permissions": []}).status_code == 403

    admin = client_for("admin")
    body = admin.get("/api/roles").get_json()
    assert [p["key"] for p in body["pages"]][:3] == ["dashboard", "ageing", "brs"]
    assert {r["id"] for r in body["roles"]} >= {"admin", "user"}

    created = admin.post("/api/roles", json={"name": "Accounts", "permissions": ["brs", "brs_prompts", "brs"]})
    assert created.status_code == 201
    assert created.get_json()["permissions"] == ["brs", "brs_prompts"]

    rid = created.get_json()["id"]
    assert admin.put(f"/api/roles/{rid}", json={"name": "Accounts", "permissions": ["ageing"]}).get_json()["permissions"] == ["ageing"]
    assert admin.delete(f"/api/roles/{rid}").status_code == 200


def test_role_validation(client_for):
    admin = client_for("admin")
    assert admin.post("/api/roles", json={"name": "", "permissions": []}).status_code == 422
    assert admin.post("/api/roles", json={"name": "Bad", "permissions": ["roles"]}).status_code == 422
    assert admin.post("/api/roles", json={"name": "viewer", "permissions": []}).status_code == 409  # case-insensitive clash


def test_the_administrator_role_is_fixed(client_for):
    admin = client_for("admin")
    assert admin.put("/api/roles/admin", json={"name": "Administrator", "permissions": []}).status_code == 422
    assert admin.delete("/api/roles/admin").status_code == 422


def test_a_role_in_use_cannot_be_deleted(client_for, db):
    role = _role(db, "Collections", ["ageing"])
    client_for(role.id)
    res = client_for("admin").delete(f"/api/roles/{role.id}")
    assert res.status_code == 422
    assert "1 user" in res.get_json()["detail"]


# ------------------------------------------------------------ enforcement

def test_me_reports_the_role_pages(client_for, db):
    assert client_for("user").get("/api/auth/me").get_json()["permissions"] == ["dashboard", "ageing", "brs"]
    me = client_for("admin").get("/api/auth/me").get_json()
    assert me["isAdmin"] is True and "ai_settings" in me["permissions"]

    role = _role(db, "Reconciler", ["brs"])
    me = client_for(role.id).get("/api/auth/me").get_json()
    assert (me["roleName"], me["permissions"], me["isAdmin"]) == ("Reconciler", ["brs"], False)


def test_the_api_follows_the_role(client_for, db):
    reconciler = client_for(_role(db, "Reconciler", ["brs"]).id)
    assert reconciler.get("/api/brs/engines").status_code == 200
    assert reconciler.get("/api/brs/prompts").status_code == 200
    assert reconciler.get("/api/datasets").status_code == 403
    assert reconciler.get("/api/users").status_code == 403
    assert reconciler.post("/api/brs/prompts", json={"name": "x", "text": "y"}).status_code == 403

    librarian = client_for(_role(db, "Librarian", ["brs_prompts", "ai_settings", "datasets"]).id)
    assert librarian.post("/api/brs/prompts", json={"name": "x", "text": "y"}).status_code == 201
    assert librarian.get("/api/settings/ai").status_code == 200
    assert librarian.get("/api/settings/data-folder").status_code == 200
    assert librarian.get("/api/datasets?includeInactive=1").status_code == 200
    assert librarian.get("/api/brs/engines").status_code == 403
    # Saving a layout is part of the Dashboard page, which this role lacks.
    assert librarian.put("/api/dashboard/config", json={"payload": {}}).status_code == 403


def test_a_role_with_no_pages_reaches_nothing(client_for, db):
    nobody = client_for(_role(db, "Parked", []).id)
    assert nobody.get("/api/auth/me").status_code == 200
    for path in ("/api/datasets", "/api/brs/engines", "/api/users", "/api/settings/ai"):
        assert nobody.get(path).status_code == 403, path


# ------------------------------------------------------------ user management safeguards

@pytest.fixture()
def manager(client_for, db):
    """Holds User Management and the Dashboard, nothing else."""
    return client_for(_role(db, "Manager", ["users", "dashboard"]).id)


def test_a_manager_cannot_create_administrators_or_wider_roles(manager, db):
    wider = _role(db, "Wider", ["dashboard", "ai_settings"])
    narrower = _role(db, "Narrower", ["dashboard"])
    assert manager.post("/api/users", json={"username": "u_admin", "role": "admin"}).status_code == 403
    assert manager.post("/api/users", json={"username": "u_wide", "role": wider.id}).status_code == 403
    assert manager.post("/api/users", json={"username": "u_narrow", "role": narrower.id}).status_code == 201
    db.delete(crud.get_user_by_username(db, "u_narrow"))
    db.commit()


def test_a_manager_cannot_touch_accounts_with_more_access(manager, client_for, db):
    admin_client = client_for("admin")
    viewer_client = client_for("user")   # Viewer has ageing + brs, which Manager lacks
    for target in (admin_client, viewer_client):
        assert manager.patch(f"/api/users/{target.user_id}", json={"password": "x"}).status_code == 403
        assert manager.delete(f"/api/users/{target.user_id}").status_code == 403

    peer = client_for(_role(db, "Peer", ["dashboard"]).id)
    assert manager.patch(f"/api/users/{peer.user_id}", json={"fullName": "Renamed"}).status_code == 200
    assert manager.patch(f"/api/users/{peer.user_id}", json={"role": "admin"}).status_code == 403


def test_nobody_can_change_their_own_role(manager, client_for, db):
    assert manager.patch(f"/api/users/{manager.user_id}", json={"role": "user"}).status_code == 422
    admin = client_for("admin")
    assert admin.patch(f"/api/users/{admin.user_id}", json={"role": "user"}).status_code == 422


def test_the_role_list_marks_what_a_manager_may_assign(manager, db):
    _role(db, "Narrower", ["dashboard"])
    roles = {r["name"]: r["assignable"] for r in manager.get("/api/roles").get_json()["roles"]}
    assert roles["Administrator"] is False
    assert roles["Viewer"] is False
    assert roles["Narrower"] is True
    assert roles["Manager"] is True


def test_unknown_roles_are_rejected(client_for):
    admin = client_for("admin")
    assert admin.post("/api/users", json={"username": "ghost", "role": "nope"}).status_code == 422
