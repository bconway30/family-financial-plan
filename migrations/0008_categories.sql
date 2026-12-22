-- Holdings view: what kind of fund each security is (e.g. "US large cap", "US small/mid cap"). Chosen from LISTS.category.
ALTER TABLE securities ADD COLUMN category TEXT;
