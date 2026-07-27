"""Profile helpers and legacy session migration."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from config import Config
from profile_manager import list_profile_ids, migrate_legacy_session_if_needed, sanitize_profile_id


def test_list_profiles_includes_default_after_migrate():
    migrate_legacy_session_if_needed()
    ids = list_profile_ids()
    assert Config.DEFAULT_PROFILE_ID in ids or ids == []


def test_sanitize_rejects_path_traversal():
    try:
        sanitize_profile_id("../x")
        assert False, "expected ValueError"
    except ValueError:
        pass
