"""Dashboard Save and Refresh for every user with the Dashboard: personal
layouts on top of a shared default that Administrators set."""
from app import crud


def test_a_viewer_saves_a_personal_layout_others_dont_see(client_for):
    admin, alice, bob = client_for("admin"), client_for("user"), client_for("user")

    admin.put("/api/dashboard/config", json={"payload": {"chartTypes": {"c1": "bar"}}})
    saved = alice.put("/api/dashboard/config", json={"payload": {"chartTypes": {"c1": "line"}}})
    assert saved.status_code == 200
    assert saved.get_json()["scope"] == "personal"

    assert alice.get("/api/dashboard/config").get_json()["payload"]["chartTypes"] == {"c1": "line"}
    # Bob and the admin still see the shared default.
    for other in (bob, admin):
        body = other.get("/api/dashboard/config").get_json()
        assert body["scope"] == "default"
        assert body["payload"]["chartTypes"] == {"c1": "bar"}


def test_reset_returns_to_the_current_default(client_for):
    admin, alice = client_for("admin"), client_for("user")
    alice.put("/api/dashboard/config", json={"payload": {"chartTypes": {"c1": "line"}}})
    admin.put("/api/dashboard/config", json={"payload": {"chartTypes": {"c1": "doughnut"}}})

    body = alice.delete("/api/dashboard/config").get_json()
    assert body["scope"] == "default"
    assert body["payload"]["chartTypes"] == {"c1": "doughnut"}


def test_an_admin_save_sets_the_default_for_everyone_without_a_personal_layout(client_for):
    admin, alice = client_for("admin"), client_for("user")
    assert admin.put("/api/dashboard/config", json={"payload": {"activeFileName": "A.CSV"}}).get_json()["scope"] == "default"
    assert alice.get("/api/dashboard/config").get_json()["payload"] == {"activeFileName": "A.CSV"}


def test_every_dashboard_user_can_refresh(client_for, data_folder):
    assert client_for("user").post("/api/datasets/refresh").status_code == 200
    # Reordering and purging stay with Data Sources.
    assert client_for("user").put("/api/datasets/order", json={"datasetIds": []}).status_code == 403


def test_deleting_a_user_removes_their_personal_layout(client_for, db):
    from app.models import DashboardConfig

    alice = client_for("user")
    alice.put("/api/dashboard/config", json={"payload": {"x": 1}})
    assert client_for("admin").delete(f"/api/users/{alice.user_id}").status_code == 200
    db.expire_all()
    assert db.query(DashboardConfig).filter(DashboardConfig.scope == f"user:{alice.user_id}").count() == 0
