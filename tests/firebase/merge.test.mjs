import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeGuestData } from "../../src/lib/merge-guest.ts";

const data = () => ({
  library: [], mangaLibrary: [], reviews: [], lists: [], diary: [],
  settings: { favoriteAnimeIds: [], favoriteMangaIds: [], favoriteAnimeCatalog: [], favoriteMangaCatalog: [] }
});

test("merge keeps existing entries and adds distinct guest entries", () => {
  const existing = data();
  const guest = data();
  existing.library = [{ mal_id: 1, rating: 9 }];
  guest.library = [{ mal_id: 1, rating: 5 }, { mal_id: 2, rating: 8 }];
  existing.lists = [{ id: "default", animeIds: [1] }];
  guest.lists = [{ id: "default", animeIds: [2] }];
  const merged = mergeGuestData(existing, guest);
  assert.deepEqual(merged.library.map(x => [x.mal_id, x.rating]), [[1, 9], [2, 8]]);
  assert.deepEqual(merged.lists[0].animeIds, [1, 2]);
});
