"""
Page permissions: what a role can be granted.

Every page in the sidebar is one permission key. A role is a named set of
keys; a user has one role and sees -- and can call the API behind -- only
the pages in it. The frontend mirrors this list in src/lib/pages.js for
icons and paths; the labels and sections the Roles screen shows come from
here, via GET /api/roles.

Two roles are special:
  * "admin" -- the built-in Administrator. Always every page, plus the Roles
    page itself; its dashboard Save sets the shared default layout (everyone
    else's Save is personal). It cannot be edited or deleted.
  * "user"  -- the seeded Viewer role, with what plain users could reach
    before roles existed. It is an ordinary, editable role; it keeps the id
    "user" only so accounts created before roles existed need no migration.

The Roles page is deliberately NOT a permission: whoever can edit roles can
give themselves anything, so it stays with Administrators.
"""

ADMIN_ROLE_ID = "admin"
VIEWER_ROLE_ID = "user"

PAGES = [
    {"key": "dashboard", "section": "Dashboard", "label": "Dashboard",
     "description": "The dataset files, KPIs, charts and table; refresh the data and save a personal layout."},
    {"key": "ageing", "section": "Tools", "label": "Collection Ageing Builder",
     "description": "Build SC collection ageing workbooks from SAP open-items dumps."},
    {"key": "brs", "section": "Tools", "label": "BRS Reconciliation",
     "description": "Reconcile a bank statement against the SAP extract with AI."},
    {"key": "datasets", "section": "Administration", "label": "Data Sources",
     "description": "Set the data folder, refresh it, and purge missing files."},
    {"key": "users", "section": "Administration", "label": "User Management",
     "description": "Create, edit and remove accounts -- only with roles inside this one."},
    {"key": "brs_prompts", "section": "Administration", "label": "BRS Prompt Library",
     "description": "Add, edit, import and delete the reconciliation prompts."},
    {"key": "ai_settings", "section": "Administration", "label": "AI Settings",
     "description": "API keys and models for the BRS reconciliation engines."},
]

PAGE_KEYS = [p["key"] for p in PAGES]

VIEWER_DEFAULT = ["dashboard", "ageing", "brs"]


def clean_keys(keys) -> list[str]:
    """Known keys only, in sidebar order, no duplicates."""
    wanted = {str(k) for k in (keys or [])}
    return [k for k in PAGE_KEYS if k in wanted]
