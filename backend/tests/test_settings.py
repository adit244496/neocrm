"""The admin-set data folder: it overrides .env, and only an admin can set it."""
from app import crud
from tests.conftest import write_csv


def test_saved_folder_overrides_env_and_drives_refresh(db, data_folder, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    write_csv(other, "Units.CSV", ["Plant"], [["1109"]])

    assert crud.get_data_folder(db) == str(data_folder)
    crud.set_data_folder(db, str(other), "admin")

    assert crud.get_data_folder(db) == str(other)
    assert crud.data_folder_dict(db)["source"] == "settings"
    summary = crud.refresh_datasets(db)
    assert summary["folder"] == str(other)
    assert summary["filesFound"] == 1


def test_clearing_the_saved_folder_falls_back_to_env(db, data_folder, tmp_path):
    crud.set_data_folder(db, str(tmp_path), "admin")
    info = crud.set_data_folder(db, "", "admin")
    assert info["source"] == "env"
    assert info["path"] == str(data_folder)


def test_non_admin_cannot_read_or_set_the_folder(client_for, data_folder, tmp_path):
    client = client_for("user")
    assert client.get("/api/settings/data-folder").status_code == 403
    assert client.put("/api/settings/data-folder", json={"path": str(tmp_path)}).status_code == 403


def test_admin_can_set_the_folder(client_for, db, data_folder, tmp_path):
    client = client_for("admin")
    res = client.put("/api/settings/data-folder", json={"path": f'"{tmp_path}"'})
    assert res.status_code == 200
    assert res.get_json()["path"] == str(tmp_path)
    db.expire_all()
    assert crud.get_data_folder(db) == str(tmp_path)


def test_a_folder_the_server_cannot_see_is_rejected(client_for, db, data_folder, tmp_path):
    client = client_for("admin")
    res = client.put("/api/settings/data-folder", json={"path": str(tmp_path / "nope")})
    assert res.status_code == 422
    assert crud.get_data_folder(db) == str(data_folder)
